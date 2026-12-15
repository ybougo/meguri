//! ファイルを見る・差分を見る。
//!
//! ファイルは Windows 側から UNC（`\\wsl.localhost\<distro>\...`）で直接読む。一覧・変更・HEAD の中身は WSL 側の git で取る。
//! ファイルの中身はログに書かない。

use crate::{log, wslcmd};
use meguri_core::files::{self, Change, DirEntry, MAX_BYTES};
use serde::Serialize;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

#[derive(Serialize)]
pub struct FileText {
    text: String,
    /// UTF-8 として読めない部分があった（保存すると壊れるので、画面では編集させない）
    lossy: bool,
    /// 最終更新（UNIX 時刻のミリ秒）。読み直すかどうかの判定に使う
    mtime: u64,
    /// シンボリックリンクをたどって読んだときの、リンク先の WSL のパス（最終更新の確認と保存はこちらに対して行う）
    real: Option<String>,
}

/// WSL のパスを、このプロセスから開けるパスにする（Windows では UNC。開発用の Linux ではそのまま）
fn local_path(distro: &str, path: &str) -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        files::unc_path(distro, path).map(PathBuf::from).map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        files::check_distro(distro).map_err(|e| e.to_string())?;
        files::check_path(path).map(PathBuf::from).map_err(|e| e.to_string())
    }
}

fn mtime_of(meta: &std::fs::Metadata) -> u64 {
    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64)
}

fn too_large(size: u64) -> String {
    format!("大きすぎるので表示できません（{:.1} MB。上限 {} MB）", size as f64 / 1_048_576.0, MAX_BYTES / 1_048_576)
}

/// WSL のシンボリックリンクか（Windows からは、たどれない reparse point に見える）
fn is_link(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        meta.file_type().is_symlink() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

/// WSL 側でリンクを調べる（`readlink` でリンクに書かれたパス、`realpath -e` でたどった先）。出力の 1 行目を返す
fn link_query(distro: &str, program: &str, path: &str) -> Result<String, String> {
    let args = meguri_core::wsl::exec_args(Some(distro), &[program, "--", path]).map_err(|e| e.to_string())?;
    let output = wslcmd::run(args, None, wslcmd::QUERY_TIMEOUT)?;
    let text = String::from_utf8_lossy(&output.stdout);
    let line = text.strip_suffix('\n').unwrap_or(&text);
    if !output.status.success() || line.is_empty() || line.contains('\n') {
        return Err("リンク先が見つかりません".into());
    }
    Ok(line.to_owned())
}

/// 最終更新。たどれないリンク（Windows から見た WSL のリンク）はリンクそのものの最終更新
fn mtime_any(p: &std::path::Path) -> Option<u64> {
    std::fs::metadata(p).or_else(|_| std::fs::symlink_metadata(p)).ok().map(|m| mtime_of(&m))
}

/// テキストのファイルを読む。大きすぎるもの・バイナリは読まない。
///
/// シンボリックリンクは、`link_text` ならリンクに書かれたパスを中身として返す（git と同じ。差分の表示で使う）。
/// そうでなければリンク先を読む。Windows は WSL のリンクを UNC でたどれないので、WSL 側で `realpath` してから読む
#[tauri::command]
pub async fn read_text_file(distro: String, path: String, link_text: Option<bool>) -> Result<FileText, String> {
    crate::blocking(move || {
        let p = local_path(&distro, &path)?;
        let meta = std::fs::symlink_metadata(&p).ok();
        let link = meta.as_ref().is_some_and(is_link);
        // reparse point の属性はリンクでないものにも付くことがあるので、たどれない・リンクと分かるものだけをリンクとして扱い、
        // `readlink` で読めなければ普通のファイルとして読む
        let followable = std::fs::metadata(&p).is_ok();
        let symlink = meta.is_some_and(|m| m.file_type().is_symlink());
        if link
            && link_text == Some(true)
            && (symlink || !followable)
            && let Ok(target) = link_query(&distro, "readlink", &path)
        {
            return Ok(FileText { text: target, lossy: false, mtime: mtime_any(&p).unwrap_or(0), real: None });
        }
        if link && !followable {
            let real = link_query(&distro, "realpath", &path).map_err(|e| format!("開けません: {e}"))?;
            if real == path {
                return Err("開けません: リンクをたどれません".into());
            }
            let mut file = read_plain(&local_path(&distro, &real)?)?;
            file.real = Some(real);
            return Ok(file);
        }
        read_plain(&p)
    })
    .await
}

fn read_plain(p: &std::path::Path) -> Result<FileText, String> {
    let meta = std::fs::metadata(p).map_err(|e| format!("開けません: {e}"))?;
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
        .map_err(|e| format!("読めません: {e}"))?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(too_large(bytes.len() as u64));
    }
    if files::is_binary(&bytes) {
        return Err("バイナリのファイルは表示できません".into());
    }
    let lossy = std::str::from_utf8(&bytes).is_err();
    Ok(FileText { text: String::from_utf8_lossy(&bytes).into_owned(), lossy, mtime: mtime_of(&meta), real: None })
}

/// ファイルに書き込み、新しい最終更新を返す。
///
/// `expected` を渡したときは、ファイルが消えたか最終更新が違えば書かずにエラーにする。
/// 実行権限などの属性を変えないよう、一時ファイルを使わずに既存のファイルへ上書きする
#[tauri::command]
pub async fn write_text_file(distro: String, path: String, text: String, expected: Option<u64>) -> Result<u64, String> {
    crate::blocking(move || {
        let p = local_path(&distro, &path)?;
        if text.len() as u64 > MAX_BYTES {
            return Err(too_large(text.len() as u64));
        }
        write_plain(&p, &text, expected)
    })
    .await
}

fn write_plain(path: &Path, text: &str, expected: Option<u64>) -> Result<u64, String> {
    let save_error = |e: io::Error| {
        if expected.is_some() && e.kind() == io::ErrorKind::NotFound {
            CONFLICT.into()
        } else {
            format!("保存できません: {e}")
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
        return Err(CONFLICT.into());
    }
    file.write_all(text.as_bytes()).and_then(|()| file.set_len(text.len() as u64)).map_err(save_error)?;
    // Windows では、書き込み用のハンドルを閉じてから最終更新を読む
    drop(file);
    std::fs::metadata(path).map(|m| mtime_of(&m)).map_err(save_error)
}

/// 保存しようとしたファイルが、開いた後にほかで書き換えられていた（画面はこの文で見分ける）
const CONFLICT: &str = "ほかで書き換えられています";

/// ファイルの最終更新（UNIX 時刻のミリ秒）。ないときは None。たどれないリンクはリンクそのものの最終更新
#[tauri::command]
pub async fn file_mtime(distro: String, path: String) -> Result<Option<u64>, String> {
    crate::blocking(move || {
        let p = local_path(&distro, &path)?;
        Ok(mtime_any(&p))
    })
    .await
}

/// ディレクトリの中身（ディレクトリが先）。シンボリックリンクはリンク先で判定する
#[tauri::command]
pub async fn list_dir(distro: String, path: String) -> Result<Vec<DirEntry>, String> {
    crate::blocking(move || {
        let p = local_path(&distro, &path)?;
        let read = std::fs::read_dir(&p).map_err(|e| format!("開けません: {e}"))?;
        let entries = read
            .filter_map(Result::ok)
            .map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                let dir = e.file_type().is_ok_and(|t| t.is_dir())
                    || (e.file_type().is_ok_and(|t| t.is_symlink())
                        && std::fs::metadata(e.path()).is_ok_and(|m| m.is_dir()));
                DirEntry { name, dir }
            })
            .collect();
        Ok(files::sort_entries(entries))
    })
    .await
}

/// worktree のファイルの一覧（ルートからのパス）。無視しているファイルは出さない
#[tauri::command]
pub async fn list_files(app: tauri::AppHandle, distro: Option<String>, path: String) -> Result<Vec<String>, String> {
    let args = files::ls_files_args(distro.as_deref(), &path).map_err(|e| e.to_string())?;
    let output = wslcmd::run_async(args, None, wslcmd::QUERY_TIMEOUT).await?;
    if !output.status.success() {
        let stderr = wslcmd::failure(&app, "list_files", &output);
        return Err(if stderr.contains("not a git repository") {
            "git のリポジトリではないので一覧を出せません。左の一覧の「ファイル」から開いてください".into()
        } else {
            stderr
        });
    }
    Ok(files::parse_ls_files(&output.stdout))
}

/// worktree の変更（HEAD との差）
#[tauri::command]
pub async fn git_changes(app: tauri::AppHandle, distro: Option<String>, path: String) -> Result<Vec<Change>, String> {
    let args = files::changes_args(distro.as_deref(), &path).map_err(|e| e.to_string())?;
    let output = wslcmd::run_async(args, None, wslcmd::QUERY_TIMEOUT).await?;
    if !output.status.success() {
        return Err(wslcmd::failure(&app, "git_changes", &output));
    }
    Ok(files::parse_changes(&output.stdout))
}

/// HEAD のときのファイルの中身。HEAD にない（追加したファイル・コミットがない）ときは None
#[tauri::command]
pub async fn git_head_text(distro: Option<String>, worktree: String, path: String) -> Result<Option<String>, String> {
    let args = files::show_head_args(distro.as_deref(), &worktree, &path).map_err(|e| e.to_string())?;
    let output = wslcmd::run_async(args, None, wslcmd::QUERY_TIMEOUT).await?;
    if !output.status.success() {
        return Ok(None);
    }
    if output.stdout.len() as u64 > MAX_BYTES {
        return Err(too_large(output.stdout.len() as u64));
    }
    if files::is_binary(&output.stdout) {
        return Err("バイナリのファイルは表示できません".into());
    }
    Ok(Some(String::from_utf8_lossy(&output.stdout).into_owned()))
}

/// 変更を破棄して HEAD のときに戻す（元に戻せないので、確認は画面で出す）。kind は git_changes の種類
#[tauri::command]
pub async fn git_discard(
    app: tauri::AppHandle,
    distro: Option<String>,
    worktree: String,
    path: String,
    orig: Option<String>,
    kind: String,
) -> Result<(), String> {
    let kind = kind.chars().next().ok_or("変更の種類がありません")?;
    let args = files::discard_args(distro.as_deref(), &worktree, &path, orig.as_deref(), kind)?;
    crate::blocking(move || {
        let output = crate::git::run_waiting_lock(args, wslcmd::QUERY_TIMEOUT)?;
        if !output.status.success() {
            return Err(wslcmd::failure_or(&app, "git_discard", &output, |status| {
                format!("破棄できません（{status}）")
            }));
        }
        log::write(&app, &format!("git_discard: {kind} {path}"));
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 通常の保存は消えたファイルを作り直さない() {
        let suffix = std::time::SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let path = std::env::temp_dir().join(format!("meguri-save-{}-{suffix}", std::process::id()));
        let mtime = write_plain(&path, "元の中身", None).unwrap();
        assert_eq!(write_plain(&path, "変更", Some(mtime.wrapping_add(1))).unwrap_err(), CONFLICT);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "元の中身");
        let mtime = write_plain(&path, "変更", Some(mtime)).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "変更");

        std::fs::remove_file(&path).unwrap();
        assert_eq!(write_plain(&path, "編集中", Some(mtime)).unwrap_err(), CONFLICT);
        assert!(!path.exists());
        write_plain(&path, "編集中", None).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "編集中");
        std::fs::remove_file(&path).unwrap();
    }
}
