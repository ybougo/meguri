//! WSL のホームの問い合わせと、フォルダ選択ダイアログ。

use crate::system::{log, wslcmd};
use meguri_core::error::AppError;
use meguri_core::{files, path, wsl};
use serde::Serialize;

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
pub async fn wsl_home(app: tauri::AppHandle, distro: Option<String>) -> Result<WslHome, AppError> {
    let args = wsl::exec_args(distro.as_deref(), &wsl::PRINT_DISTRO_AND_HOME)?;
    let output = wslcmd::run_async(args, None, wslcmd::QUERY_TIMEOUT).await?;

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
) -> Result<Option<Location>, AppError> {
    // ファイルを読むときと同じ検査を通ったものだけを使う（UNC の外を指さないように）
    let initial = match (distro.as_deref(), start.as_deref()) {
        (Some(d), Some(p)) => files::unc_path(d, p).ok(),
        _ => None,
    };
    let Some(picked) = pick_folder(&window, initial).await? else { return Ok(None) };
    let picked = picked.to_string_lossy();
    let loc = path::from_windows(&picked)
        .ok_or_else(|| format!("WSL のフォルダかドライブ上のフォルダを選んでください: {picked}"))?;
    Ok(Some(Location { distro: loc.distro, path: loc.path }))
}

/// エクスプローラーからターミナルに落としたファイル（Windows のパス）を、ターミナルのディストリビューション（分からなければ
/// None。そのときは何も貼らない）で読める WSL のパスにして、貼る文にする。ドライブのパスは、そのディストリビューションの
/// `wslpath` で直す（マウント先は WSL の設定で変わり、マウントしていないドライブは直せない）。`wslpath` を動かせなかった
/// ときは、ドライブのパスだけを貼らない
#[tauri::command]
pub async fn dropped_paths(paths: Vec<String>, distro: Option<String>) -> Result<path::DroppedPaths, AppError> {
    let plans = path::plan_drop(&paths, distro.as_deref());
    let drives: Vec<&str> =
        plans.iter().filter_map(|p| if let path::DropPlan::Drive(w) = p { Some(w.as_str()) } else { None }).collect();
    // 多くのファイルを落としたときは、コマンドラインに収まるよう分けて直す。直せなかった分だけを貼らない
    let mut converted: Vec<path::DriveResult> = Vec::with_capacity(drives.len());
    for batch in path::wslpath_batches(&drives) {
        let results = match distro.as_deref() {
            Some(distro) => {
                let output = wslcmd::run_async(path::wslpath_args(distro, &batch)?, None, wslcmd::QUERY_TIMEOUT).await;
                output.ok().filter(|o| o.status.success()).map(|o| path::parse_wslpath(&o.stdout))
            }
            None => None,
        };
        // 動かせなかった分は、マウントしていないと決めつけない
        let mut results = results.unwrap_or_default();
        results.resize(batch.len(), path::DriveResult::Unknown);
        converted.extend(results);
    }
    Ok(path::finish_drop(&paths, &plans, &converted))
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
