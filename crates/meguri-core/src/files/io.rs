//! テキストのファイルの読み書き（Windows 側からは UNC のパスで呼ぶ）。

use super::{MAX_BYTES, is_binary};
use crate::error::AppError;
use serde::Serialize;
use std::io::{self, Read, Write};
use std::path::Path;
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct FileText {
    pub text: String,
    /// UTF-8 として読めない部分があった（保存すると壊れるので、画面では編集させない）
    pub lossy: bool,
    /// 最終更新（UNIX 時刻のミリ秒）。読み直すかどうかの判定に使う
    pub mtime: u64,
    /// シンボリックリンクをたどって読んだときの、リンク先の WSL のパス（最終更新の確認と保存はこちらに対して行う）
    pub real: Option<String>,
}

/// 最終更新（UNIX 時刻のミリ秒）
pub fn mtime_of(meta: &std::fs::Metadata) -> u64 {
    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64)
}

/// ファイルが変わったかを見分ける値（最終更新・大きさ・中身のハッシュ）。ないときは None。最終更新は書いた側が元に戻せる
/// ので、読める大きさの普通のファイルは中身でも見分ける。シンボリックリンクはリンクに書かれたパスで見分ける
pub fn stamp_of(p: &Path) -> Option<String> {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let meta = std::fs::symlink_metadata(p).ok()?;
    let mut hasher = DefaultHasher::new();
    if let Ok(target) = std::fs::read_link(p) {
        target.hash(&mut hasher);
    } else if meta.is_file() && meta.len() <= MAX_BYTES {
        let mut bytes = Vec::new();
        std::fs::File::open(p).and_then(|f| f.take(MAX_BYTES).read_to_end(&mut bytes)).ok()?;
        bytes.hash(&mut hasher);
    }
    Some(format!("{}:{}:{:x}", mtime_of(&meta), meta.len(), hasher.finish()))
}

pub fn too_large(size: u64) -> AppError {
    AppError::other(format!(
        "大きすぎるので表示できません（{:.1} MB。上限 {} MB）",
        size as f64 / 1_048_576.0,
        MAX_BYTES / 1_048_576
    ))
}

/// 開けなかったときのエラー。ないときは not_found（画面は、消したファイルなら差分に切り替える）
pub fn open_error(e: &io::Error) -> AppError {
    let message = format!("開けません: {e}");
    if e.kind() == io::ErrorKind::NotFound { AppError::not_found(message) } else { AppError::other(message) }
}

/// テキストのファイルを読む。大きすぎるもの・バイナリ・普通のファイルでないものは読まない
pub fn read_plain(p: &Path) -> Result<FileText, AppError> {
    let meta = std::fs::metadata(p).map_err(|e| open_error(&e))?;
    if meta.is_dir() {
        return Err("フォルダです".into());
    }
    // /dev/zero や名前付きパイプなど、普通のファイルでないものは読まない（大きさが 0 と出ても終わりがない・止まる）
    if !meta.is_file() {
        return Err("普通のファイルではないので開けません".into());
    }
    if meta.len() > MAX_BYTES {
        return Err(too_large(meta.len()));
    }
    // 調べた後に大きくなっても、上限より多くは読まない
    let mut bytes = Vec::new();
    std::fs::File::open(p)
        .and_then(|f| f.take(MAX_BYTES + 1).read_to_end(&mut bytes))
        .map_err(|e| AppError::other(format!("読めません: {e}")))?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(too_large(bytes.len() as u64));
    }
    if is_binary(&bytes) {
        return Err("バイナリのファイルは表示できません".into());
    }
    let lossy = std::str::from_utf8(&bytes).is_err();
    Ok(FileText { text: String::from_utf8_lossy(&bytes).into_owned(), lossy, mtime: mtime_of(&meta), real: None })
}

/// 保存しようとしたファイルが、開いた後にほかで書き換えられていた・消えていた
fn conflict() -> AppError {
    AppError::conflict("ほかで書き換えられています")
}

/// ファイルに書き込み、新しい最終更新を返す。
///
/// `expected` を渡したときは、ファイルが消えたか最終更新が違えば書かずに conflict にする。
/// 実行権限などの属性を変えないよう、一時ファイルを使わずに既存のファイルへ上書きする
pub fn write_plain(path: &Path, text: &str, expected: Option<u64>) -> Result<u64, AppError> {
    if text.len() as u64 > MAX_BYTES {
        return Err(too_large(text.len() as u64));
    }
    let save_error = |e: io::Error| {
        if expected.is_some() && e.kind() == io::ErrorKind::NotFound {
            conflict()
        } else {
            AppError::other(format!("保存できません: {e}"))
        }
    };
    let not_file = "普通のファイルではないので書き込めません";
    if std::fs::metadata(path).is_ok_and(|m| !m.is_file()) {
        return Err(not_file.into());
    }
    // 最終更新の確認と書き込みは同じファイルに対して行う。通常の保存では、開く直前に消えたファイルも作り直さない
    let mut file = std::fs::File::options().write(true).create(expected.is_none()).open(path).map_err(save_error)?;
    let meta = file.metadata().map_err(save_error)?;
    if !meta.is_file() {
        return Err(not_file.into());
    }
    if expected.is_some_and(|expected| mtime_of(&meta) != expected) {
        return Err(conflict());
    }
    file.write_all(text.as_bytes()).and_then(|()| file.set_len(text.len() as u64)).map_err(save_error)?;
    // Windows では、書き込み用のハンドルを閉じてから最終更新を読む
    drop(file);
    std::fs::metadata(path).map(|m| mtime_of(&m)).map_err(save_error)
}

/// 全文検索の置換で書き換える。`root`（探した worktree）の中の、`path` で名前を指したファイルそのものだけを書く
/// （途中のフォルダやファイルがシンボリックリンクなら書かない）。開いたファイルの中身が `original`（置換の前に読んだもの）と
/// 1 バイトでも違えば、ほかで書き換えられたとして書かずに conflict にする（最終更新の時刻だけでは、同じミリ秒の中の
/// 書き換えを見分けられないため）。読んで比べてから書くまでを同じハンドルで行い、間を短くする
/// `final_path` は、開いたファイルの実際の場所（OS に開いたハンドルから引く。分からなければ書かない）。
/// 比べてから書くまでの間に、ほかのプログラムが書いたものは見分けられない（WSL のファイルを Windows から書くので、
/// ロックで止められない）。書き込みの途中で失敗したときは、中身が変わったかもしれないことをエラーの文で知らせる
pub fn replace_plain(
    root: &Path,
    path: &Path,
    original: &str,
    text: &str,
    final_path: impl Fn(&std::fs::File) -> Option<std::path::PathBuf>,
) -> Result<u64, AppError> {
    if text.len() as u64 > MAX_BYTES {
        return Err(too_large(text.len() as u64));
    }
    // 書くのは、探した worktree の中で、名前で指したファイルそのもの（途中のフォルダもファイルもリンクでないもの）。
    // 開いたハンドルの実際の場所が、worktree の実際の場所に名前をつないだものと同じかで確かめる（調べてから開くまでに
    // 差し替えられても、外のファイルや別のファイルに書かないように）
    let outside = || AppError::other("探した場所の外のファイルは置き換えません");
    let rel = path.strip_prefix(root).map_err(|_| outside())?;
    if rel.components().any(|c| !matches!(c, std::path::Component::Normal(_))) {
        return Err(outside());
    }
    // 探した worktree の場所もリンクでないこと（検索した後に worktree の場所がリンクに差し替えられて、別の場所を指すように
    // なっても書かないように）
    let real_root = std::fs::canonicalize(root).map_err(|_| outside())?;
    if !same_path(&real_root, root) {
        return Err(outside());
    }
    let expected = real_root.join(rel);
    let save_error = |e: io::Error| AppError::other(format!("保存できません: {e}"));
    let mut file = std::fs::File::options().read(true).write(true).open(path).map_err(save_error)?;
    if final_path(&file).as_ref() != Some(&expected) {
        return Err(AppError::conflict("シンボリックリンクか、調べた後に差し替えられたファイルは置き換えません"));
    }
    let meta = file.metadata().map_err(save_error)?;
    if !meta.is_file() {
        return Err("普通のファイルではないので書き込めません".into());
    }
    let mut current = Vec::new();
    (&mut file).take(MAX_BYTES + 1).read_to_end(&mut current).map_err(save_error)?;
    if current != original.as_bytes() {
        return Err(conflict());
    }
    // 書く直前にも、開いたファイルが同じ場所にあるか確かめる（読んでいる間に名前を変えられたものに書かないように。
    // これより後の短い間の変化は見分けられない）
    if final_path(&file).as_ref() != Some(&expected) {
        return Err(AppError::conflict("読んでいる間にファイルが動かされました"));
    }
    use std::io::{Seek, SeekFrom};
    file.seek(SeekFrom::Start(0))
        .and_then(|_| file.write_all(text.as_bytes()))
        .and_then(|()| file.set_len(text.len() as u64))
        .map_err(|e| {
            AppError::incomplete(format!("書き込みの途中で失敗しました（中身が変わっているかもしれません）: {e}"))
        })?;
    drop(file);
    // 書き終えた後に最終更新を読めなくても、書き込みは終わっているので失敗にしない
    Ok(std::fs::metadata(path).map(|m| mtime_of(&m)).unwrap_or(0))
}

/// 2 つのパスが同じ場所を同じ名前で指すか
fn same_path(a: &Path, b: &Path) -> bool {
    same_plain(&plain_path(a), &plain_path(b))
}

/// [`same_path`] の比べ方。UNC（`\\wsl.localhost\Ubuntu\…`）のサーバー名と共有名（ディストリビューション名）だけは、
/// Windows が大文字と小文字を区別しないので区別せずに比べる。その先は WSL のパスで、大文字と小文字だけが違うフォルダも
/// 別のものなので、そのまま比べる
fn same_plain(a: &str, b: &str) -> bool {
    match (unc_parts(a), unc_parts(b)) {
        (Some((sa, ha, ra)), Some((sb, hb, rb))) => {
            sa.eq_ignore_ascii_case(sb) && ha.eq_ignore_ascii_case(hb) && ra == rb
        }
        (None, None) => a == b,
        _ => false,
    }
}

/// UNC のパスを、サーバー名・共有名・その先に分ける。UNC でなければ None
fn unc_parts(p: &str) -> Option<(&str, &str, &str)> {
    let rest = p.strip_prefix(r"\\")?;
    let (server, rest) = rest.split_once('\\')?;
    let (share, tail) = rest.split_once('\\').unwrap_or((rest, ""));
    Some((server, share, tail))
}

/// パスを比べるための形（Windows の `\\?\UNC\` や `\\?\` の前置きを外し、区切りの違いをならす）
fn plain_path(p: &Path) -> String {
    let s = p.to_string_lossy();
    let s = s.strip_prefix(r"\\?\UNC\").map(|rest| format!(r"\\{rest}")).unwrap_or_else(|| s.to_string());
    let s = s.strip_prefix(r"\\?\").map(str::to_owned).unwrap_or(s);
    s.trim_end_matches(['/', '\\']).to_owned()
}

/// 開いたファイルの実際の場所（Linux では /proc/self/fd から引く）。分からなければ None
#[cfg(unix)]
pub fn opened_path(file: &std::fs::File) -> Option<std::path::PathBuf> {
    use std::os::fd::AsRawFd;
    std::fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd())).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn パスは_unc_のサーバー名と共有名だけ大文字と小文字を区別せずに比べる() {
        assert!(same_plain(r"\\wsl.localhost\Ubuntu\home\me", r"\\WSL.LOCALHOST\ubuntu\home\me"));
        assert!(!same_plain(r"\\wsl.localhost\Ubuntu\home\me", r"\\wsl.localhost\Ubuntu\home\Me"));
        assert!(!same_plain(r"\\wsl.localhost\Ubuntu\a", r"\\wsl.localhost\Debian\a"));
        assert!(same_plain("/home/me", "/home/me"));
        assert!(!same_plain("/home/me", "/home/Me"));
        assert!(!same_plain("/home/me", r"\\wsl.localhost\Ubuntu\home\me"));
        assert_eq!(plain_path(Path::new(r"\\?\UNC\wsl.localhost\Ubuntu\r\")), r"\\wsl.localhost\Ubuntu\r");
    }

    #[test]
    #[cfg(unix)]
    fn 置換は中身が同じときだけ書き_外のファイルとリンクは書かない() {
        let dir = std::env::temp_dir().join(format!(
            "meguri-replace-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("root")).unwrap();
        let file = dir.join("root/a.txt");
        std::fs::write(&file, "foo\n").unwrap();
        // 中身が違えば書かない
        assert_eq!(
            replace_plain(&dir.join("root"), &file, "fooo\n", "bar\n", opened_path).unwrap_err().code,
            crate::error::ErrorCode::Conflict
        );
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "foo\n");
        replace_plain(&dir.join("root"), &file, "foo\n", "bar\n", opened_path).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "bar\n");
        // 短くしたときは後ろを切る
        replace_plain(&dir.join("root"), &file, "bar\n", "b", opened_path).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "b");
        // 外のファイルを指すリンクと、外のファイル
        let outside = dir.join("outside.txt");
        std::fs::write(&outside, "foo").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, dir.join("root/link.txt")).unwrap();
            assert!(replace_plain(&dir.join("root"), &dir.join("root/link.txt"), "foo", "x", opened_path).is_err());
            // 探した worktree の場所そのものがリンクなら書かない
            std::os::unix::fs::symlink(dir.join("root"), dir.join("root-link")).unwrap();
            assert!(
                replace_plain(&dir.join("root-link"), &dir.join("root-link/a.txt"), "b", "x", opened_path).is_err()
            );
            // worktree の中の別のファイルを指すリンクも書かない（名前で指したファイルそのものだけ）
            std::os::unix::fs::symlink(&file, dir.join("root/alias.txt")).unwrap();
            assert!(replace_plain(&dir.join("root"), &dir.join("root/alias.txt"), "b", "x", opened_path).is_err());
            assert_eq!(std::fs::read_to_string(&file).unwrap(), "b");
            std::os::unix::fs::symlink(&dir, dir.join("root/up")).unwrap();
            assert!(
                replace_plain(&dir.join("root"), &dir.join("root/up/outside.txt"), "foo", "x", opened_path).is_err()
            );
        }
        assert!(replace_plain(&dir.join("root"), &outside, "foo", "x", opened_path).is_err());
        // 調べた後に差し替えられて、開いたものが外のファイルだった（開いたハンドルの場所で見分ける）
        let swapped = outside.clone();
        assert!(replace_plain(&dir.join("root"), &file, "b", "x", |_| Some(swapped.clone())).is_err());
        assert!(replace_plain(&dir.join("root"), &file, "b", "x", |_| None).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "b");
        assert_eq!(std::fs::read_to_string(&outside).unwrap(), "foo");
        let _ = std::fs::remove_dir_all(&dir);
    }
    use crate::error::ErrorCode;

    fn temp(name: &str) -> std::path::PathBuf {
        let suffix = std::time::SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        std::env::temp_dir().join(format!("meguri-{name}-{}-{suffix}", std::process::id()))
    }

    #[test]
    fn 通常の保存は消えたファイルを作り直さない() {
        let path = temp("save");
        let mtime = write_plain(&path, "元の中身", None).unwrap();
        assert_eq!(write_plain(&path, "変更", Some(mtime.wrapping_add(1))).unwrap_err().code, ErrorCode::Conflict);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "元の中身");
        let mtime = write_plain(&path, "変更", Some(mtime)).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "変更");

        std::fs::remove_file(&path).unwrap();
        assert_eq!(write_plain(&path, "編集中", Some(mtime)).unwrap_err().code, ErrorCode::Conflict);
        assert!(!path.exists());
        write_plain(&path, "編集中", None).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "編集中");
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn 短くした中身で上書きしても前の中身が残らない() {
        let path = temp("shrink");
        let mtime = write_plain(&path, "長い長い中身", None).unwrap();
        write_plain(&path, "短い", Some(mtime)).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "短い");
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn 最終更新と大きさを戻した書き換えも見分ける() {
        let path = temp("stamp");
        std::fs::write(&path, "aaaa").unwrap();
        let time = std::fs::metadata(&path).unwrap().modified().unwrap();
        let before = stamp_of(&path).unwrap();
        assert_eq!(stamp_of(&path).unwrap(), before);
        std::fs::write(&path, "bbbb").unwrap();
        std::fs::File::options().write(true).open(&path).unwrap().set_modified(time).unwrap();
        assert_ne!(stamp_of(&path).unwrap(), before);
        std::fs::remove_file(&path).unwrap();
        assert_eq!(stamp_of(&path), None);
    }

    #[test]
    fn 読めない理由を種類で返す() {
        let path = temp("read");
        assert_eq!(read_plain(&path).unwrap_err().code, ErrorCode::NotFound);
        std::fs::write(&path, b"a\0b").unwrap();
        assert_eq!(read_plain(&path).unwrap_err().code, ErrorCode::Other);
        std::fs::write(&path, b"\xff\xfe ok").unwrap();
        let file = read_plain(&path).unwrap();
        assert!(file.lossy);
        std::fs::remove_file(&path).unwrap();
        assert_eq!(read_plain(&std::env::temp_dir()).unwrap_err().code, ErrorCode::Other);
    }
}
