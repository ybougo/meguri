//! WSL のホームの問い合わせと、フォルダ選択ダイアログ。

use crate::{log, wslcmd};
use meguri_core::{path, wsl};
use serde::Serialize;
use std::time::Duration;

#[derive(Serialize)]
pub struct WslHome {
    distro: String,
    home: String,
}

#[derive(Serialize)]
pub struct Location {
    /// None なら既定のディストリビューション
    distro: Option<String>,
    path: String,
}

/// 既定（または指定）のディストリビューション名とホームディレクトリを返す
#[tauri::command]
pub async fn wsl_home(app: tauri::AppHandle, distro: Option<String>) -> Result<WslHome, String> {
    let args = wsl::exec_args(distro.as_deref(), &wsl::PRINT_DISTRO_AND_HOME).map_err(|e| e.to_string())?;
    let output = tauri::async_runtime::spawn_blocking(move || wslcmd::run(args, None, Duration::from_secs(30)))
        .await
        .map_err(|e| e.to_string())??;

    let stdout = String::from_utf8_lossy(&output.stdout);
    match wsl::parse_distro_and_home(&stdout) {
        Some((distro, home)) => Ok(WslHome { distro, home }),
        None => {
            log::write(&app, &format!("wsl_home: 読み取れません（{}、stdout {} bytes）", output.status, stdout.len()));
            Err("WSL のホームディレクトリを取得できません".into())
        }
    }
}

/// フォルダを選ばせて WSL の場所を返す。キャンセルなら None。
///
/// `distro` と `start`（WSL のパス）が分かっていれば、そこを最初に開く。
#[tauri::command]
pub async fn pick_directory(
    window: tauri::WebviewWindow,
    distro: Option<String>,
    start: Option<String>,
) -> Result<Option<Location>, String> {
    let initial = match (distro.as_deref(), start.as_deref()) {
        (Some(d), Some(p)) if p.starts_with('/') => Some(path::to_unc(d, p)),
        _ => None,
    };
    let Some(picked) = pick_folder(&window, initial).await? else { return Ok(None) };
    let picked = picked.to_string_lossy();
    let loc = path::from_windows(&picked)
        .ok_or_else(|| format!("WSL のフォルダかドライブ上のフォルダを選んでください: {picked}"))?;
    Ok(Some(Location { distro: loc.distro, path: loc.path }))
}

#[cfg(windows)]
async fn pick_folder(
    window: &tauri::WebviewWindow,
    initial: Option<String>,
) -> Result<Option<std::path::PathBuf>, String> {
    let mut dialog = rfd::AsyncFileDialog::new().set_title("開くフォルダを選ぶ").set_parent(window);
    if let Some(dir) = initial {
        dialog = dialog.set_directory(dir);
    }
    Ok(dialog.pick_folder().await.map(|h| h.path().to_path_buf()))
}

#[cfg(not(windows))]
async fn pick_folder(_: &tauri::WebviewWindow, _: Option<String>) -> Result<Option<std::path::PathBuf>, String> {
    Err("フォルダの選択は Windows 版だけで使えます".into())
}
