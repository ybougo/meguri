//! ファイルを見る機能のうち、OS に依存しない部分。
//!
//! ファイルは Windows 側から UNC（`\\wsl.localhost\<distro>\...`）で直接読む（`wsl.exe` を起動しない分速い）。
//! ここでは、読む場所の検査、バイナリの判定、ファイルの一覧（`git ls-files`）の引数と出力の読み取りを行う。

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
}

impl std::fmt::Display for PathError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidPath(p) => write!(f, "WSL の絶対パスを指定してください: {p:?}"),
            Self::InvalidDistro(d) => write!(f, "ディストリビューション名が正しくありません: {d:?}"),
        }
    }
}

impl std::error::Error for PathError {}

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

/// UNC のパス（Windows から WSL のファイルを読むとき）
pub fn unc_path(distro: &str, path: &str) -> Result<String, PathError> {
    Ok(crate::path::to_unc(check_distro(distro)?, check_path(path)?))
}

/// 先頭の 8 KB に NUL があればバイナリとみなす
pub fn is_binary(bytes: &[u8]) -> bool {
    bytes[..bytes.len().min(8192)].contains(&0)
}

/// worktree のファイルの一覧を出す `wsl.exe` の引数（追跡しているものと、無視していない未追跡のもの）
pub fn ls_files_args(distro: Option<&str>, path: &str) -> Result<Vec<String>, WslError> {
    git::git_args(distro, path, &["ls-files", "--cached", "--others", "--exclude-standard", "-z"])
}

/// `git ls-files -z` の出力を読む。重複（変更のある追跡ファイルは 2 回出ることがある）を除き、名前の順に並べる
pub fn parse_ls_files(stdout: &[u8]) -> Vec<String> {
    let text = String::from_utf8_lossy(stdout);
    let mut files: Vec<String> = text.split('\0').filter(|s| !s.is_empty()).map(str::to_owned).collect();
    files.sort();
    files.dedup();
    files.truncate(MAX_FILES);
    files
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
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

/// 変更のあるファイル（`git status` の 1 行）
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Change {
    /// リポジトリのルートからのパス
    pub path: String,
    /// 名前を変えたときの元のパス
    pub orig: Option<String>,
    /// M（変更）・A（追加）・D（削除）・R（名前の変更）・U（未追跡）・C（競合）
    pub kind: char,
    /// index に入れた（git add した）変更があるか
    pub staged: bool,
}

/// worktree の変更の一覧を出す `wsl.exe` の引数（HEAD との差。未追跡のファイルは 1 つずつ出す）
pub fn changes_args(distro: Option<&str>, path: &str) -> Result<Vec<String>, WslError> {
    git::git_args(distro, path, &["status", "--porcelain=v1", "-z", "--untracked-files=all"])
}

/// `git status --porcelain=v1 -z` の出力を読む
pub fn parse_changes(stdout: &[u8]) -> Vec<Change> {
    let text = String::from_utf8_lossy(stdout);
    let mut fields = text.split('\0');
    let mut changes = Vec::new();
    while let Some(entry) = fields.next() {
        // `XY パス`。形の違う行は飛ばす（文字の途中で切ってパニックしないよう get で取る）
        let (Some(xy), Some(path)) = (entry.get(..2), entry.get(3..).filter(|p| !p.is_empty())) else {
            continue;
        };
        let mut xy = xy.chars();
        let (x, y) = (xy.next().unwrap_or(' '), xy.next().unwrap_or(' '));
        let path = path.to_owned();
        // 名前の変更・コピーは、次のフィールドが元のパス。index の側（X）だけでなく、作業ツリーの側（Y）の名前の変更
        // （`git add -N` した新しい名前と、消した元の名前の組）でも続く
        let renamed = matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C');
        let orig = if renamed { fields.next().map(str::to_owned) } else { None };
        let kind = match (x, y) {
            ('?', _) => 'U',
            ('U', _) | (_, 'U') | ('A', 'A') | ('D', 'D') => 'C',
            ('R', _) | (_, 'R') => 'R',
            ('A', _) | ('C', _) => 'A',
            ('D', _) | (_, 'D') => 'D',
            _ => 'M',
        };
        changes.push(Change { path, orig, kind, staged: !matches!(x, ' ' | '?') });
    }
    changes.sort_by(|a, b| a.path.cmp(&b.path));
    // index から消して作業ツリーに作り直したパスは `D ` と `??` の順で出る。HEAD と比べる一覧では 1 件にまとめる
    changes.dedup_by(|next, prev| {
        if next.path == prev.path && next.kind == 'U' && prev.kind == 'D' {
            prev.kind = 'M';
            true
        } else {
            false
        }
    });
    changes
}

/// HEAD のときのファイルの中身を出す `wsl.exe` の引数。path はリポジトリのルートからのパス
pub fn show_head_args(distro: Option<&str>, worktree: &str, path: &str) -> Result<Vec<String>, PathError> {
    let spec = format!("HEAD:{}", check_rel(path)?);
    git::git_args(distro, worktree, &["show", &spec]).map_err(|e| PathError::InvalidPath(e.to_string()))
}

/// リポジトリのルートからのパスを検査する（空・絶対パス・`..`・制御文字は拒む）
fn check_rel(path: &str) -> Result<&str, PathError> {
    let bad = path.is_empty()
        || path.starts_with('/')
        || path.chars().any(char::is_control)
        || path.split('/').any(|s| s == "..");
    if bad { Err(PathError::InvalidPath(path.into())) } else { Ok(path) }
}

/// 破棄するファイルのパスを検査する。[`check_rel`] に加え、オプションと取り違えないよう `-` 始まりも拒む
fn check_discard_path(path: &str) -> Result<&str, String> {
    match check_rel(path) {
        Ok(p) if !p.starts_with('-') => Ok(p),
        _ => Err(PathError::InvalidPath(path.into()).to_string()),
    }
}

/// 変更を破棄して HEAD のときに戻す `wsl.exe` の引数。conflict 中のファイルは破棄しない。
///
/// - 変更・削除: `git restore --source=HEAD --staged --worktree`（git add したものも戻す）
/// - 追加（index に入れた新しいファイル）: `git rm -f`（ファイルも消す）
/// - 未追跡: `git clean -f`（ファイルを消す）
/// - 名前の変更: 新旧両方のパスを 1 回の restore で戻す（HEAD にない新しいパスは消える）
///
/// パスは `--literal-pathspecs` で文字どおりに扱う。git は pathspec を glob や `:(...)` の指定として読むので、
/// そのままだと `*.log` という名前のファイルを破棄したときに、ほかの `.log` も消えてしまう
pub fn discard_args(
    distro: Option<&str>,
    worktree: &str,
    path: &str,
    orig: Option<&str>,
    kind: char,
) -> Result<Vec<String>, String> {
    let path = check_discard_path(path)?;
    let git = |args: &[&str]| {
        let args: Vec<&str> = std::iter::once("--literal-pathspecs").chain(args.iter().copied()).collect();
        git::git_args(distro, worktree, &args).map_err(|e| e.to_string())
    };
    let restore = |paths: &[&str]| {
        let mut args = vec!["restore", "--source=HEAD", "--staged", "--worktree", "--"];
        args.extend_from_slice(paths);
        git(&args)
    };
    match kind {
        'M' | 'D' => restore(&[path]),
        'A' => git(&["rm", "-f", "-q", "--", path]),
        'U' => git(&["clean", "-f", "-q", "--", path]),
        'R' => {
            let orig = check_discard_path(orig.ok_or("名前の変更の元のパスがありません")?)?;
            restore(&[orig, path])
        }
        'C' => Err("conflict しているファイルは破棄できません。ターミナルで解決してください".into()),
        _ => Err(format!("変更の種類が正しくありません: {kind}")),
    }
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
    fn 変更の一覧を読む() {
        let out = b" M src/a.ts\0M  src/b.ts\0R  new.ts\0old.ts\0?? memo.md\0 D gone.rs\0A  added.rs\0UU conflict.rs\0";
        let c = parse_changes(out);
        let get = |p: &str| c.iter().find(|x| x.path == p).unwrap().clone();
        assert_eq!(c.len(), 7);
        assert_eq!((get("src/a.ts").kind, get("src/a.ts").staged), ('M', false));
        assert_eq!((get("src/b.ts").kind, get("src/b.ts").staged), ('M', true));
        assert_eq!((get("new.ts").kind, get("new.ts").orig.as_deref()), ('R', Some("old.ts")));
        assert_eq!((get("memo.md").kind, get("memo.md").staged), ('U', false));
        assert_eq!(get("gone.rs").kind, 'D');
        assert_eq!(get("added.rs").kind, 'A');
        assert_eq!(get("conflict.rs").kind, 'C');
        assert_eq!(c[0].path, "added.rs");
    }

    #[test]
    fn head_の中身の引数() {
        let args = show_head_args(None, "/r", "src/a b.ts").unwrap();
        assert_eq!(args.last().unwrap(), "HEAD:src/a b.ts");
        assert_eq!(show_head_args(None, "/r", "-a.ts").unwrap().last().unwrap(), "HEAD:-a.ts");
        for p in ["", "/etc/passwd", "../x", "a/../../b", "a\nb"] {
            assert!(show_head_args(None, "/r", p).is_err(), "{p:?}");
        }
    }

    #[test]
    fn 破棄の引数() {
        // `git -C <worktree> --literal-pathspecs` より後
        let tail = |v: &Vec<String>| {
            let git = v.iter().position(|a| a == "git").unwrap();
            assert_eq!(v[git + 3], "--literal-pathspecs");
            v[git + 4..].join(" ")
        };
        let m = discard_args(None, "/r", "app/a.rb", None, 'M').unwrap();
        assert_eq!(tail(&m), "restore --source=HEAD --staged --worktree -- app/a.rb");
        assert_eq!(tail(&discard_args(None, "/r", "n.rb", None, 'A').unwrap()), "rm -f -q -- n.rb");
        assert_eq!(tail(&discard_args(None, "/r", "memo.md", None, 'U').unwrap()), "clean -f -q -- memo.md");
        let r = discard_args(None, "/r", "new.rb", Some("old.rb"), 'R').unwrap();
        assert_eq!(tail(&r), "restore --source=HEAD --staged --worktree -- old.rb new.rb");
        assert!(discard_args(None, "/r", "c.rb", None, 'C').is_err());
        assert!(discard_args(None, "/r", "new.rb", None, 'R').is_err());
        for p in ["", "/etc/passwd", "../x", "-rf", "a\nb"] {
            assert!(discard_args(None, "/r", p, None, 'M').is_err(), "{p:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn 破棄は名前が_glob_に見えるファイルだけを消す() {
        let suffix = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("meguri-discard-{}-{suffix}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let git = |args: &[&str]| std::process::Command::new("git").arg("-C").arg(&dir).args(args).output().unwrap();
        assert!(git(&["init", "-q"]).status.success());
        for name in ["*.log", "a.log", ":!x"] {
            std::fs::write(dir.join(name), "").unwrap();
        }
        for name in ["*.log", ":!x"] {
            let args = discard_args(None, dir.to_str().unwrap(), name, None, 'U').unwrap();
            // `wsl.exe -e` の後ろを、そのまま WSL の中で動かすのと同じように動かす
            let argv = &args[args.iter().position(|a| a == "-e").unwrap() + 1..];
            let out = std::process::Command::new(&argv[0]).args(&argv[1..]).output().unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        }
        let left: Vec<String> =
            std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(left.contains(&"a.log".to_owned()), "{left:?}");
        assert!(!left.contains(&"*.log".to_owned()) && !left.contains(&":!x".to_owned()), "{left:?}");
    }

    #[test]
    fn 作業ツリーの側の名前の変更は元のパスを読み飛ばさない() {
        let c = parse_changes(b" R b.txt\0a.txt\0 M c.txt\0");
        assert_eq!(c.len(), 2, "{c:?}");
        assert_eq!(
            (c[0].path.as_str(), c[0].orig.as_deref(), c[0].kind, c[0].staged),
            ("b.txt", Some("a.txt"), 'R', false)
        );
        assert_eq!((c[1].path.as_str(), c[1].kind), ("c.txt", 'M'));
    }

    #[cfg(unix)]
    #[test]
    fn 名前の変更と同じパスに作り直したファイルを破棄する() {
        let suffix = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("meguri-restore-{}-{suffix}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let git = |args: &[&str]| {
            let output = std::process::Command::new("git").arg("-C").arg(&dir).args(args).output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            output.stdout
        };
        let status = || git(&["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
        git(&["init", "-q"]);
        std::fs::write(dir.join("old.txt"), "HEAD\n").unwrap();
        git(&["add", "old.txt"]);
        git(&["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "HEAD"]);

        let discard = |change: &Change| {
            let args =
                discard_args(None, dir.to_str().unwrap(), &change.path, change.orig.as_deref(), change.kind).unwrap();
            let argv = &args[args.iter().position(|a| a == "-e").unwrap() + 1..];
            let output = std::process::Command::new(&argv[0]).args(&argv[1..]).output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            assert!(status().is_empty());
            assert_eq!(std::fs::read_to_string(dir.join("old.txt")).unwrap(), "HEAD\n");
        };

        git(&["rm", "--cached", "-q", "old.txt"]);
        std::fs::write(dir.join("old.txt"), "作り直した中身\n").unwrap();
        let changes = parse_changes(&status());
        assert_eq!(changes, [Change { path: "old.txt".into(), orig: None, kind: 'M', staged: true }]);
        discard(&changes[0]);

        git(&["mv", "old.txt", "new.txt"]);
        let changes = parse_changes(&status());
        assert_eq!(changes, [Change { path: "new.txt".into(), orig: Some("old.txt".into()), kind: 'R', staged: true }]);
        discard(&changes[0]);

        std::fs::rename(dir.join("old.txt"), dir.join("new.txt")).unwrap();
        git(&["add", "-N", "new.txt"]);
        let changes = parse_changes(&status());
        assert_eq!(
            changes,
            [Change { path: "new.txt".into(), orig: Some("old.txt".into()), kind: 'R', staged: false }]
        );
        discard(&changes[0]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn 形の違う変更の行は飛ばす() {
        assert_eq!(parse_changes("M日本\0 M \0?? ok.md\0".as_bytes()).len(), 1);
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
