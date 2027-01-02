//! ファイルを見る機能のうち、OS に依存しない部分。
//!
//! ファイルは Windows 側から UNC（`\\wsl.localhost\<distro>\...`）で直接読む（`wsl.exe` を起動しない分速い）。
//! ここでは、読む場所の検査、バイナリの判定、ファイルの一覧（`git ls-files`）の引数と出力の読み取りを行う。
//! 変更の一覧と破棄は [`changes`]、ブランチの変更（分岐点との差）とコミットのときの中身は [`branch`]、ファイルの読み書きは [`io`]、
//! 全文検索は [`search`]。

pub mod branch;
pub mod changes;
pub mod io;
pub mod paste;
pub mod search;

pub use branch::*;
pub use changes::*;
pub use io::*;
pub use search::*;

use crate::git;
use crate::wsl::{self, WslError};

/// 表示するファイルの大きさの上限
pub const MAX_BYTES: u64 = 2 * 1024 * 1024;

/// ファイルの一覧に出す数の上限
pub const MAX_FILES: usize = 50_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PathError {
    /// 絶対パスでない、`..` を含む、制御文字を含む
    InvalidPath(String),
    /// ディストリビューション名に使えない文字がある
    InvalidDistro(String),
    /// Windows が末尾の `.` と空白を取り除いて、別のファイルを開いてしまう名前
    TrimmedByWindows(String),
}

impl std::fmt::Display for PathError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidPath(p) => write!(f, "WSL の絶対パスを指定してください: {p:?}"),
            Self::TrimmedByWindows(p) => write!(f, "名前が「.」か空白で終わるので、Windows からは開けません: {p:?}"),
            Self::InvalidDistro(d) => write!(f, "ディストリビューション名が正しくありません: {d:?}"),
        }
    }
}

impl std::error::Error for PathError {}

impl From<PathError> for crate::error::AppError {
    fn from(e: PathError) -> Self {
        Self::other(e.to_string())
    }
}

/// WSL のパスを検査する。`/` で始まり、`.` や `..` の要素や制御文字を含まないこと
/// （UNC にしたとき、別のディストリビューションや Windows 側に出ないように）
pub fn check_path(path: &str) -> Result<&str, PathError> {
    let ok = path.starts_with('/')
        && !path.chars().any(|c| c.is_control() || c == '\\')
        && !path.split('/').any(|seg| seg == "." || seg == "..");
    if ok { Ok(path) } else { Err(PathError::InvalidPath(path.into())) }
}

pub fn check_distro(distro: &str) -> Result<&str, PathError> {
    if wsl::is_valid_distro(distro) { Ok(distro) } else { Err(PathError::InvalidDistro(distro.into())) }
}

/// UNC のパス（Windows から WSL のファイルを読むとき）。`.` か空白で終わる名前は、Windows が取り除いて別のファイルを
/// 指すので受け付けない（`build.sh.` の代わりに `build.sh` を見せたり書き換えたりしないように）
pub fn unc_path(distro: &str, path: &str) -> Result<String, PathError> {
    let (distro, path) = (check_distro(distro)?, check_path(path)?);
    if path.split('/').any(|seg| seg.ends_with(['.', ' '])) {
        return Err(PathError::TrimmedByWindows(path.into()));
    }
    Ok(crate::path::to_unc(distro, path))
}

/// 先頭の 8 KB に NUL があればバイナリとみなす
pub fn is_binary(bytes: &[u8]) -> bool {
    bytes[..bytes.len().min(8192)].contains(&0)
}

/// worktree のファイルの一覧を出す `wsl.exe` の引数（追跡しているものと、無視していない未追跡のもの）
pub fn ls_files_args(distro: Option<&str>, path: &str) -> Result<Vec<String>, WslError> {
    git::background_git_args(distro, path, &["ls-files", "--cached", "--others", "--exclude-standard", "-z"])
}

/// `git ls-files -z` の出力を読む。重複（変更のある追跡ファイルは 2 回出ることがある）を除き、名前の順に並べる
pub fn parse_ls_files(stdout: &[u8]) -> Vec<String> {
    let mut files: Vec<String> = stdout.split(|&b| b == 0).filter_map(relative_path).map(str::to_owned).collect();
    files.sort();
    files.dedup();
    files.truncate(MAX_FILES);
    files
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct DirEntry {
    pub name: String,
    pub dir: bool,
}

/// ディレクトリの中身を並べる（ディレクトリが先、それぞれ名前の順。大文字・小文字は区別しない）。`.git` は出さない
pub fn sort_entries(mut entries: Vec<DirEntry>) -> Vec<DirEntry> {
    entries.retain(|e| e.name != ".git");
    entries.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    entries
}

/// リポジトリのルートからのパスを検査する（空・絶対パス・`..`・制御文字は拒む）
pub(crate) fn check_rel(path: &str) -> Result<&str, PathError> {
    let bad =
        path.chars().any(|c| c.is_control() || c == '\\') || path.split('/').any(|s| matches!(s, "" | "." | ".."));
    if bad { Err(PathError::InvalidPath(path.into())) } else { Ok(path) }
}

/// ファイル名のバイトが失われると別のファイルを指すので、開けるパスだけを返す
fn relative_path(bytes: &[u8]) -> Option<&str> {
    check_rel(std::str::from_utf8(bytes).ok()?).ok()
}

/// 変更の一覧に出すパスと、表示だけにするか。[`relative_path`] で開けない名前（UTF-8 として読めない、`\` や制御文字を含む、
/// 入れ子のリポジトリの `dir/` のようなフォルダ）も、件数と一覧が合うよう表示だけの項目として残す。読めないバイトと制御文字は
/// `\xFF` のように書く。表示だけの名前は `\` か空の区切りを含むので、[`check_rel`] を通らない（別のファイルを指さない）
fn listed_path(bytes: &[u8]) -> Option<(String, bool)> {
    if bytes.is_empty() {
        return None;
    }
    if let Some(path) = relative_path(bytes) {
        return Some((path.to_owned(), false));
    }
    let mut shown = String::new();
    for chunk in bytes.utf8_chunks() {
        for c in chunk.valid().chars() {
            if c.is_control() {
                shown.extend(c.escape_default());
            } else {
                shown.push(c);
            }
        }
        for b in chunk.invalid() {
            shown.push_str(&format!("\\x{b:02X}"));
        }
    }
    Some((shown, true))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn パスを検査する() {
        assert!(check_path("/home/me/repo/src/main.rs").is_ok());
        assert!(check_path("/home/me/作業 用/a.ts").is_ok());
        assert!(check_path("/home/me/.config/x").is_ok());
        for p in ["", "repo/a.rs", "~/a", "/a/../b", "/a/./b", "/a\\b", "/a\nb", "/a\0b"] {
            assert!(check_path(p).is_err(), "{p:?}");
        }
    }

    #[test]
    fn ディストリビューション名を検査する() {
        assert!(check_distro("Ubuntu-24.04").is_ok());
        for d in ["", ".", "..", "Ubuntu\\x", "a b", "a/b"] {
            assert!(check_distro(d).is_err(), "{d:?}");
        }
    }

    #[test]
    fn unc_にする() {
        assert_eq!(unc_path("Ubuntu", "/home/me/a.ts").unwrap(), r"\\wsl.localhost\Ubuntu\home\me\a.ts");
        assert!(unc_path("..", "/etc/passwd").is_err());
        assert!(unc_path("Ubuntu", "/home/../../x").is_err());
        for bad in ["/r/build.sh.", "/r/build.sh ", "/r/dir./a", "/r/..."] {
            assert!(matches!(unc_path("Ubuntu", bad), Err(PathError::TrimmedByWindows(_))), "{bad}");
        }
    }

    #[test]
    fn バイナリを見分ける() {
        assert!(!is_binary("日本語\nfn main() {}".as_bytes()));
        assert!(is_binary(b"\x89PNG\r\n\x1a\n\0\0"));
        assert!(!is_binary(b""));
    }

    #[test]
    fn ファイルの一覧を読む() {
        assert_eq!(parse_ls_files(b"src/b.ts\0src/a.ts\0src/b.ts\0\0"), ["src/a.ts", "src/b.ts"]);
        assert_eq!(ls_files_args(Some("Ubuntu"), "/r").unwrap()[..3], ["-d".to_string(), "Ubuntu".into(), "-e".into()]);
    }

    #[test]
    fn ディレクトリの中身を並べる() {
        let e = |name: &str, dir| DirEntry { name: name.into(), dir };
        assert_eq!(
            sort_entries(vec![e("b.ts", false), e(".git", true), e("src", true), e("A.md", false), e("docs", true)]),
            [e("docs", true), e("src", true), e("A.md", false), e("b.ts", false)]
        );
    }
}
