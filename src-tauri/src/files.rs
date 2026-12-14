//! ファイルを見る・差分を見る（SPEC §4.3）。
//!
//! ファイルは Windows 側から UNC（`\\wsl.localhost\<distro>\...`）で直接読む。一覧・変更・HEAD の中身は WSL 側の git で取る。
//! ファイルの中身はログに書かない。

use crate::{log, wslcmd};
use meguri_core::files::{self, Change, DirEntry, MAX_BYTES};
use serde::Serialize;
use std::io::Read;
use std::path::PathBuf;
use std::time::{Duration, UNIX_EPOCH};

#[derive(Serialize)]
pub struct FileText {
    text: String,
    /// UTF-8 として読めない部分があった（保存すると壊れるので、画面では編集させない）
    lossy: bool,
    /// 最終更新（UNIX 時刻のミリ秒）。読み直すかどうかの判定に使う
    mtime: u64,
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

/// テキストのファイルを読む。大きすぎるもの・バイナリは読まない
#[tauri::command]
pub async fn read_text_file(distro: String, path: String) -> Result<FileText, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = local_path(&distro, &path)?;
        let meta = std::fs::metadata(&p).map_err(|e| format!("開けません: {e}"))?;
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
        std::fs::File::open(&p)
            .and_then(|f| f.take(MAX_BYTES + 1).read_to_end(&mut bytes))
            .map_err(|e| format!("読めません: {e}"))?;
        if bytes.len() as u64 > MAX_BYTES {
            return Err(too_large(bytes.len() as u64));
        }
        if files::is_binary(&bytes) {
            return Err("バイナリのファイルは表示できません".into());
        }
        let lossy = std::str::from_utf8(&bytes).is_err();
        Ok(FileText { text: String::from_utf8_lossy(&bytes).into_owned(), lossy, mtime: mtime_of(&meta) })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// ファイルに書き込み、新しい最終更新を返す。
///
/// `expected` を渡したときは、ファイルの最終更新がそれと違えば（ほかで書き換えられていれば）書かずにエラーにする。
/// 実行権限などの属性を変えないよう、一時ファイルを使わずに既存のファイルへ上書きする
#[tauri::command]
pub async fn write_text_file(distro: String, path: String, text: String, expected: Option<u64>) -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = local_path(&distro, &path)?;
        if text.len() as u64 > MAX_BYTES {
            return Err(too_large(text.len() as u64));
        }
        if std::fs::metadata(&p).is_ok_and(|m| !m.is_file()) {
            return Err("普通のファイルではないので書き込めません".into());
        }
        if let (Some(expected), Ok(meta)) = (expected, std::fs::metadata(&p))
            && mtime_of(&meta) != expected
        {
            return Err(CONFLICT.into());
        }
        std::fs::write(&p, text.as_bytes()).map_err(|e| format!("保存できません: {e}"))?;
        Ok(std::fs::metadata(&p).map(|m| mtime_of(&m)).unwrap_or(0))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 保存しようとしたファイルが、開いた後にほかで書き換えられていた（画面はこの文で見分ける）
const CONFLICT: &str = "ほかで書き換えられています";

/// ファイルの最終更新（UNIX 時刻のミリ秒）。ないときは None
#[tauri::command]
pub async fn file_mtime(distro: String, path: String) -> Result<Option<u64>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = local_path(&distro, &path)?;
        Ok(std::fs::metadata(p).ok().map(|m| mtime_of(&m)))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// ディレクトリの中身（ディレクトリが先）。シンボリックリンクはリンク先で判定する
#[tauri::command]
pub async fn list_dir(distro: String, path: String) -> Result<Vec<DirEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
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
    .map_err(|e| e.to_string())?
}

/// worktree のファイルの一覧（ルートからのパス）。無視しているファイルは出さない
#[tauri::command]
pub async fn list_files(app: tauri::AppHandle, distro: Option<String>, path: String) -> Result<Vec<String>, String> {
    let args = files::ls_files_args(distro.as_deref(), &path).map_err(|e| e.to_string())?;
    let output = tauri::async_runtime::spawn_blocking(move || wslcmd::run(args, None, Duration::from_secs(30)))
        .await
        .map_err(|e| e.to_string())??;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        log::write(&app, &format!("list_files: 失敗（{}）: {stderr}", output.status));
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
    let output = tauri::async_runtime::spawn_blocking(move || wslcmd::run(args, None, Duration::from_secs(30)))
        .await
        .map_err(|e| e.to_string())??;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        log::write(&app, &format!("git_changes: 失敗（{}）: {stderr}", output.status));
        return Err(stderr);
    }
    Ok(files::parse_changes(&output.stdout))
}

/// HEAD のときのファイルの中身。HEAD にない（追加したファイル・コミットがない）ときは None
#[tauri::command]
pub async fn git_head_text(distro: Option<String>, worktree: String, path: String) -> Result<Option<String>, String> {
    let args = files::show_head_args(distro.as_deref(), &worktree, &path).map_err(|e| e.to_string())?;
    let output = tauri::async_runtime::spawn_blocking(move || wslcmd::run(args, None, Duration::from_secs(30)))
        .await
        .map_err(|e| e.to_string())??;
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
    let steps = files::discard_args(distro.as_deref(), &worktree, &path, orig.as_deref(), kind)?;
    tauri::async_runtime::spawn_blocking(move || {
        for args in steps {
            let output = wslcmd::run(args, None, Duration::from_secs(30))?;
            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
                log::write(&app, &format!("git_discard: 失敗（{}）: {stderr}", output.status));
                return Err(if stderr.is_empty() {
                    format!("破棄できません（{}）", output.status)
                } else {
                    stderr
                });
            }
        }
        log::write(&app, &format!("git_discard: {kind} {path}"));
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
