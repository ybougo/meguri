//! worktree の状態の問い合わせと fetch（SPEC §5）。

use crate::{log, wslcmd};
use meguri_core::git::{self, GitOp, RepoStatus};
use std::time::Duration;

/// 指定したフォルダのリポジトリの worktree と状態
#[tauri::command]
pub async fn repo_status(app: tauri::AppHandle, distro: Option<String>, path: String) -> Result<RepoStatus, String> {
    let args = git::status_args(distro.as_deref(), &path).map_err(|e| e.to_string())?;
    let output = tauri::async_runtime::spawn_blocking(move || {
        wslcmd::run(args, Some(git::STATUS_SCRIPT), Duration::from_secs(30))
    })
    .await
    .map_err(|e| e.to_string())??;
    git::parse_status(&output.stdout).map_err(|e| {
        // stderr には git のエラー文だけが出る（ファイルの中身は出ない）
        let stderr = String::from_utf8_lossy(&output.stderr);
        log::write(&app, &format!("repo_status: {e}（{}、stderr: {}）", output.status, stderr.trim()));
        e.to_string()
    })
}

/// `git fetch`。認証を聞かれる remote では待たずに失敗する
#[tauri::command]
pub async fn repo_fetch(app: tauri::AppHandle, distro: Option<String>, path: String) -> Result<(), String> {
    let args = git::fetch_args(distro.as_deref(), &path).map_err(|e| e.to_string())?;
    let output = tauri::async_runtime::spawn_blocking(move || wslcmd::run(args, None, Duration::from_secs(120)))
        .await
        .map_err(|e| e.to_string())??;
    if output.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    log::write(&app, &format!("repo_fetch: 失敗（{}）: {stderr}", output.status));
    Err(if stderr.is_empty() { format!("git fetch が失敗しました（{}）", output.status) } else { stderr })
}

/// worktree で git の操作（pull・リセット・ブランチの切り替え）をする。成功したら git の出力の最後の行を返す。
///
/// 切り替え先のブランチが見つからないときは、GitHub で作られたばかりでまだ fetch していないことが多いので、
/// fetch してからもう一度試す（`git switch` は同じ名前のリモートのブランチがあれば追跡ブランチを作る）。
#[tauri::command]
pub async fn repo_op(app: tauri::AppHandle, distro: Option<String>, path: String, op: GitOp) -> Result<String, String> {
    let run = {
        let (distro, path) = (distro.clone(), path.clone());
        move |op: &GitOp| -> Result<std::process::Output, String> {
            let args = git::op_args(distro.as_deref(), &path, op)?;
            wslcmd::run(args, None, Duration::from_secs(120))
        }
    };
    let op_name = match &op {
        GitOp::Pull => "pull",
        GitOp::ResetToUpstream => "reset",
        GitOp::Switch { .. } => "switch",
        GitOp::Track { .. } => "track",
    };
    let output = tauri::async_runtime::spawn_blocking(move || {
        let first = run(&op)?;
        let not_found = String::from_utf8_lossy(&first.stderr).contains("invalid reference");
        if first.status.success() || !matches!(op, GitOp::Switch { .. }) || !not_found {
            return Ok(first);
        }
        let args = git::fetch_args(distro.as_deref(), &path).map_err(|e| e.to_string())?;
        wslcmd::run(args, None, Duration::from_secs(120))?;
        run(&op)
    })
    .await
    .map_err(|e| e.to_string())??;

    let text = format!("{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
    let last = text.lines().map(str::trim).filter(|l| !l.is_empty()).last().unwrap_or("").to_owned();
    if output.status.success() {
        Ok(last)
    } else {
        log::write(&app, &format!("repo_op {op_name}: 失敗（{}）: {}", output.status, text.trim()));
        // 最後の行だけだと理由が分からないことがあるので、エラーは全文を返す
        Err(text.trim().to_owned())
    }
}

/// GitKraken が WSL 側に入っているか（入っていなければメニューに出さない）
#[tauri::command]
pub async fn gitkraken_available(distro: Option<String>) -> bool {
    let Ok(args) = meguri_core::apps::gitkraken_check_args(distro.as_deref()) else { return false };
    tauri::async_runtime::spawn_blocking(move || wslcmd::run(args, None, Duration::from_secs(30)))
        .await
        .ok()
        .and_then(Result::ok)
        .is_some_and(|o| o.status.success())
}

/// GitKraken（WSL 側に入っているもの）でリポジトリを開き、そのウィンドウを前に出す。
///
/// 起動済みの GitKraken は、渡したリポジトリのタブに切り替える（開いていなければタブを足す）。
#[tauri::command]
pub async fn open_in_gitkraken(app: tauri::AppHandle, distro: Option<String>, path: String) -> Result<(), String> {
    let args = meguri_core::apps::gitkraken_args(distro.as_deref(), &path).map_err(|e| e.to_string())?;
    let output = tauri::async_runtime::spawn_blocking(move || wslcmd::run(args, None, Duration::from_secs(30)))
        .await
        .map_err(|e| e.to_string())??;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        log::write(&app, &format!("open_in_gitkraken: 失敗（{}）: {stderr}", output.status));
        return Err(if stderr.is_empty() {
            "GitKraken を起動できません。WSL 側に gitkraken が入っているか確認してください".into()
        } else {
            stderr
        });
    }
    // 初めて起動するときはウィンドウが出るまで数秒かかるので、待ちながら探す
    tauri::async_runtime::spawn_blocking(move || {
        crate::focus::bring_to_front(
            |title| meguri_core::apps::is_gitkraken_window(title, distro.as_deref()),
            Duration::from_secs(15),
        )
    });
    Ok(())
}
