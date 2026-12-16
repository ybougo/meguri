//! worktree の状態の問い合わせと fetch。

use crate::system::{log, wslcmd};
use meguri_core::error::AppError;
use meguri_core::git::{self, GitOp, RepoStatus};
use std::time::Duration;

/// 指定したフォルダのリポジトリの worktree と状態
#[tauri::command]
pub async fn repo_status(app: tauri::AppHandle, distro: Option<String>, path: String) -> Result<RepoStatus, AppError> {
    let args = git::status_args(distro.as_deref(), &path)?;
    let output = wslcmd::run_async(args, Some(git::STATUS_SCRIPT), wslcmd::QUERY_TIMEOUT).await?;
    git::parse_status(&output.stdout).map_err(|e| {
        log::write(&app, &format!("repo_status: 出力を読み取れません（{}）", output.status));
        AppError::other(e.to_string())
    })
}

/// `git fetch`。認証を聞かれる remote では待たずに失敗する。
///
/// auto は定期的な自動 fetch。リポジトリの設定に通信のための外部コマンドの指定があれば、通信せずに false を返す
/// （受け取ったフォルダに仕込まれたコマンドを、利用者が操作していないのに動かさないため）。手動の fetch は止めない
#[tauri::command]
pub async fn repo_fetch(
    app: tauri::AppHandle,
    distro: Option<String>,
    path: String,
    auto: bool,
) -> Result<bool, AppError> {
    let args = git::fetch_args(distro.as_deref(), &path, auto)?;
    let output = wslcmd::run_async(args, None, wslcmd::NETWORK_TIMEOUT).await?;
    if output.status.success() {
        return Ok(true);
    }
    if auto && output.status.code() == Some(git::GIT_CONFIG_BLOCKED) {
        return Ok(false);
    }
    Err(wslcmd::failure_or(&app, "repo_fetch", &output, |status| format!("git fetch が失敗しました（{status}）"))
        .into())
}

/// worktree で git の操作（pull・リセット・ブランチの切り替え・stash）をする。成功したら git の出力の最後の行を返す。
///
/// 切り替え先のブランチが見つからないときは、GitHub で作られたばかりでまだ fetch していないことが多いので、
/// fetch してからもう一度試す（`git switch` は同じ名前のリモートのブランチがあれば追跡ブランチを作る）。
#[tauri::command]
pub async fn repo_op(
    app: tauri::AppHandle,
    distro: Option<String>,
    path: String,
    op: GitOp,
) -> Result<String, AppError> {
    let run = {
        let (distro, path) = (distro.clone(), path.clone());
        move |op: &GitOp| -> Result<std::process::Output, AppError> {
            let make_args = || -> Result<Vec<String>, AppError> {
                match op {
                    // 番号は stash するたびにずれるので、取り出す直前に（ロック待ちでやり直すときも毎回）ハッシュから番号を調べる
                    GitOp::StashPop { hash } => {
                        let list =
                            wslcmd::run(git::stash_list_args(distro.as_deref(), &path)?, None, wslcmd::QUERY_TIMEOUT)?;
                        let selector = git::find_stash(&String::from_utf8_lossy(&list.stdout), hash)
                            .ok_or("その stash が見つかりません（ほかで pop か drop したのかもしれません）")?;
                        Ok(git::stash_pop_args(distro.as_deref(), &path, &selector)?)
                    }
                    _ => Ok(git::op_args(distro.as_deref(), &path, op)?),
                }
            };
            wslcmd::run_waiting_lock(make_args, op.script(), wslcmd::NETWORK_TIMEOUT)
        }
    };
    let op_name = op.name();
    let output = crate::system::blocking::blocking(move || {
        let first = run(&op)?;
        let not_found = String::from_utf8_lossy(&first.stderr).contains("invalid reference");
        if first.status.success() || !matches!(op, GitOp::Switch { .. }) || !not_found {
            return Ok(first);
        }
        let args = git::fetch_args(distro.as_deref(), &path, false)?;
        wslcmd::run(args, None, wslcmd::NETWORK_TIMEOUT)?;
        run(&op)
    })
    .await?;

    let text = format!("{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
    let last = text.lines().map(str::trim).rfind(|l| !l.is_empty()).unwrap_or("").to_owned();
    if output.status.success() {
        Ok(last)
    } else {
        log::write(&app, &format!("repo_op {op_name}: 失敗（{}）", output.status));
        // 確認した後にブランチや HEAD が変わったので reset しなかった
        if let Some(message) = git::reset_stale_message(&String::from_utf8_lossy(&output.stderr)) {
            return Err(AppError::stale(message));
        }
        // 最後の行だけだと理由が分からないことがあるので、エラーは全文を返す
        Err(text.trim().into())
    }
}

/// GitKraken が WSL 側に入っているか（入っていなければメニューに出さない）
#[tauri::command]
pub async fn gitkraken_available(distro: Option<String>) -> bool {
    let Ok(args) = meguri_core::apps::gitkraken_check_args(distro.as_deref()) else { return false };
    wslcmd::run_async(args, None, wslcmd::QUERY_TIMEOUT).await.is_ok_and(|o| o.status.success())
}

/// GitKraken（WSL 側に入っているもの）でリポジトリを開き、そのウィンドウを前に出す。
///
/// 起動済みの GitKraken は、渡したリポジトリのタブに切り替える（開いていなければタブを足す）。
#[tauri::command]
pub async fn open_in_gitkraken(app: tauri::AppHandle, distro: Option<String>, path: String) -> Result<(), AppError> {
    let args = meguri_core::apps::gitkraken_args(distro.as_deref(), &path)?;
    let output = wslcmd::run_async(args, None, wslcmd::QUERY_TIMEOUT).await?;
    if !output.status.success() {
        return Err(wslcmd::failure_or(&app, "open_in_gitkraken", &output, |_| {
            "GitKraken を起動できません。WSL 側に gitkraken が入っているか確認してください".into()
        })
        .into());
    }
    // 初めて起動するときはウィンドウが出るまで数秒かかるので、待ちながら探す
    tauri::async_runtime::spawn_blocking(move || {
        crate::system::focus::bring_to_front(
            |title| meguri_core::apps::is_gitkraken_window(title, distro.as_deref()),
            Duration::from_secs(15),
        )
    });
    Ok(())
}
