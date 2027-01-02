//! worktree の状態の問い合わせと fetch。

use crate::system::{log, wslcmd};
use meguri_core::error::AppError;
use meguri_core::git::{self, GitOp, PullRequest, RepoStatus};
use std::time::Duration;

/// 指定したフォルダのリポジトリの worktree と状態
#[tauri::command]
pub async fn repo_status(app: tauri::AppHandle, distro: Option<String>, path: String) -> Result<RepoStatus, AppError> {
    let args = git::status_args(distro.as_deref(), &path)?;
    let output = wslcmd::query_async(&app, "repo_status", args, Some(git::STATUS_SCRIPT)).await?;
    git::parse_status(&output.stdout).map_err(|e| {
        log::write(&app, &format!("repo_status: 出力を読み取れません（{}）", output.status));
        AppError::other(e.to_string())
    })
}

/// `git fetch`。認証を聞かれる remote では待たずに失敗する。
///
/// auto は定期的な自動 fetch。リポジトリの設定に通信のための外部コマンドなどの指定があれば、通信せずに false を返す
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

/// PR の一覧を待つ時間（fetch の空きを長くふさがないように、fetch より短くする。このうち最大 10 秒は fork 元の分）
const PULL_REQUESTS_TIMEOUT: Duration = Duration::from_secs(30);

/// 手元の branch に対応する GitHub の PR。取れなかった（gh がない・ログインしていない・GitHub のリポジトリでない・
/// 通信できない）ときは None。PR は添えて出すだけなので、エラーにはしない
#[tauri::command]
pub async fn repo_pull_requests(
    app: tauri::AppHandle,
    distro: Option<String>,
    path: String,
    auto: bool,
) -> Result<Option<Vec<PullRequest>>, AppError> {
    let args = git::pull_requests_args(distro.as_deref(), &path, auto)?;
    let output = match wslcmd::run_async(args, Some(git::PULL_REQUESTS_SCRIPT), PULL_REQUESTS_TIMEOUT).await {
        Ok(output) if output.status.success() => output,
        _ => return Ok(None),
    };
    Ok(git::parse_pull_requests(&output.stdout)
        .inspect_err(|_| log::write(&app, "repo_pull_requests: 出力を読み取れません"))
        .ok())
}

/// worktree で git の操作（pull・リセット・ブランチの切り替えと作成と削除・stash）をする。成功したら git の出力の最後の行を返す。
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
    let op_name = op.name();
    let checked = op.clone();
    let output = crate::system::blocking::blocking(move || {
        let run = |op: &GitOp| -> Result<std::process::Output, AppError> {
            let mut op = op.clone();
            git::retry_while_index_locked(
                || {
                    let args = git::op_args(distro.as_deref(), &path, &op)?;
                    let mut output = wslcmd::run(args, op.script(), wslcmd::NETWORK_TIMEOUT)?;
                    if let GitOp::CreateBranch { start, .. } = &mut op {
                        let (hash, text) = git::split_start(&String::from_utf8_lossy(&output.stderr));
                        output.stderr = text.into_bytes();
                        if let Some(hash) = hash {
                            *start = hash;
                        }
                    }
                    Ok(output)
                },
                || std::thread::sleep(git::LOCK_RETRY_WAIT),
            )
        };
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
        // 確認した後にブランチや HEAD が変わったので、reset や削除をしなかった
        if let Some(message) = git::stale_message(&checked, &String::from_utf8_lossy(&output.stderr)) {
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
