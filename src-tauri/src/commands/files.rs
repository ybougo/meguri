//! ファイルを見る・差分を見る。
//!
//! ファイルは Windows 側から UNC（`\\wsl.localhost\<distro>\...`）で直接読む。一覧・変更・HEAD の中身は WSL 側の git で取る。
//! ファイルの中身はログに書かない。

use crate::system::{log, wslcmd};
use meguri_core::error::AppError;
use meguri_core::files::{self, BranchChanges, Change, DirEntry, FileText, MAX_BYTES, SearchQuery, SearchResult};
use meguri_core::git;
use std::borrow::Cow;
use std::path::PathBuf;
use std::process::Output;
use std::time::Duration;

/// WSL のパスを、このプロセスから開けるパスにする（Windows では UNC。開発用の Linux ではそのまま）
fn local_path(distro: &str, path: &str) -> Result<PathBuf, AppError> {
    #[cfg(windows)]
    {
        Ok(files::unc_path(distro, path).map(PathBuf::from)?)
    }
    #[cfg(not(windows))]
    {
        files::check_distro(distro)?;
        Ok(files::check_path(path).map(PathBuf::from)?)
    }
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

/// WSL 側でリンクを調べる（`readlink` でリンクに書かれたパス、`realpath -e` でたどった先）。出力の 1 行目を返す。
/// 見つからないときは not_found（リンク先が消えた）
fn link_query(distro: &str, program: &str, path: &str) -> Result<String, AppError> {
    let args = meguri_core::wsl::exec_args(Some(distro), &[program, "--", path])?;
    let output = wslcmd::run(args, None, wslcmd::QUERY_TIMEOUT)?;
    let text = std::str::from_utf8(&output.stdout).map_err(|_| AppError::other("リンク先の名前を読み取れません"))?;
    let line = text.strip_suffix('\n').unwrap_or(text);
    if !output.status.success() || line.is_empty() || line.contains('\n') {
        return Err(AppError::not_found("開けません: リンク先が見つかりません"));
    }
    Ok(line.to_owned())
}

/// 最終更新。たどれないリンク（Windows から見た WSL のリンク）はリンクそのものの最終更新
fn mtime_any(p: &std::path::Path) -> Option<u64> {
    std::fs::metadata(p).or_else(|_| std::fs::symlink_metadata(p)).ok().map(|m| files::mtime_of(&m))
}

/// テキストのファイルを読む。大きすぎるもの・バイナリは読まない。ないときは not_found。
///
/// シンボリックリンクは、`link_text` ならリンクに書かれたパスを中身として返す（git と同じ。差分の表示で使う）。
/// そうでなければリンク先を読む。Windows は WSL のリンクを UNC でたどれないので、WSL 側で `realpath` してから読む
#[tauri::command]
pub async fn read_text_file(distro: String, path: String, link_text: bool) -> Result<FileText, AppError> {
    crate::system::blocking::blocking(move || {
        let p = local_path(&distro, &path)?;
        let meta = std::fs::symlink_metadata(&p).ok();
        let link = meta.as_ref().is_some_and(is_link);
        // reparse point の属性はリンクでないものにも付くことがあるので、たどれない・リンクと分かるものだけをリンクとして扱い、
        // `readlink` で読めなければ普通のファイルとして読む
        let followable = std::fs::metadata(&p).is_ok();
        let symlink = meta.is_some_and(|m| m.file_type().is_symlink());
        if link
            && link_text
            && (symlink || !followable)
            && let Ok(target) = link_query(&distro, "readlink", &path)
        {
            return Ok(FileText { text: target, lossy: false, mtime: mtime_any(&p).unwrap_or(0), real: None });
        }
        if link && !followable {
            let real = link_query(&distro, "realpath", &path)?;
            if real == path {
                return Err("開けません: リンクをたどれません".into());
            }
            let mut file = files::read_plain(&local_path(&distro, &real)?)?;
            file.real = Some(real);
            return Ok(file);
        }
        files::read_plain(&p)
    })
    .await
}

/// ファイルに書き込み、新しい最終更新を返す。`expected` と最終更新が違う・消えていたときは conflict
#[tauri::command]
pub async fn write_text_file(
    distro: String,
    path: String,
    text: String,
    expected: Option<u64>,
) -> Result<u64, AppError> {
    crate::system::blocking::blocking(move || files::write_plain(&local_path(&distro, &path)?, &text, expected)).await
}

/// 全文検索の置換で書き換える。探した worktree（root）の外とシンボリックリンクは書かず、中身が original（置換の前に
/// 読んだもの）と違えば書かずに conflict にする。新しい最終更新を返す
#[tauri::command]
pub async fn replace_text_file(
    distro: String,
    root: String,
    path: String,
    original: String,
    text: String,
) -> Result<u64, AppError> {
    crate::system::blocking::blocking(move || {
        let (root, path) = (local_path(&distro, &root)?, local_path(&distro, &path)?);
        files::replace_plain(&root, &path, &original, &text, crate::system::handle_path::opened_path)
    })
    .await
}

/// シンボリックリンクをたどった先の WSL のパス（たどれない・WSL のパスに直せなければ None）。全文検索の置換で、リンク
/// 経由で開いて編集中のファイルを見分けるのに使う
#[tauri::command]
pub async fn real_path(distro: String, path: String) -> Result<Option<String>, AppError> {
    crate::system::blocking::blocking(move || {
        let p = local_path(&distro, &path)?;
        Ok(std::fs::canonicalize(p)
            .ok()
            .and_then(|r| meguri_core::path::from_windows(&r.to_string_lossy()))
            .filter(|l| l.distro.as_deref().is_none_or(|d| d.eq_ignore_ascii_case(&distro)))
            .map(|l| l.path))
    })
    .await
}

/// ファイルの最終更新（UNIX 時刻のミリ秒）。ないときは None。たどれないリンクはリンクそのものの最終更新
#[tauri::command]
pub async fn file_mtime(distro: String, path: String) -> Result<Option<u64>, AppError> {
    crate::system::blocking::blocking(move || Ok(mtime_any(&local_path(&distro, &path)?))).await
}

/// ファイルが変わったかを見分ける値（[`files::stamp_of`]）。ないときは None
#[tauri::command]
pub async fn file_stamp(distro: String, path: String) -> Result<Option<String>, AppError> {
    crate::system::blocking::blocking(move || Ok(files::stamp_of(&local_path(&distro, &path)?))).await
}

/// ディレクトリの中身（ディレクトリが先）。シンボリックリンクはリンク先で判定する
#[tauri::command]
pub async fn list_dir(distro: String, path: String) -> Result<Vec<DirEntry>, AppError> {
    crate::system::blocking::blocking(move || {
        let p = local_path(&distro, &path)?;
        let read = std::fs::read_dir(&p).map_err(|e| files::open_error(&e))?;
        let entries = read
            .filter_map(Result::ok)
            .filter_map(|e| {
                let name = e.file_name().into_string().ok()?;
                let dir = e.file_type().is_ok_and(|t| t.is_dir())
                    || (e.file_type().is_ok_and(|t| t.is_symlink())
                        && std::fs::metadata(e.path()).is_ok_and(|m| m.is_dir()));
                Some(DirEntry { name, dir })
            })
            .collect();
        Ok(files::sort_entries(entries))
    })
    .await
}

/// worktree のファイルの一覧（ルートからのパス）。無視しているファイルは出さない
#[tauri::command]
pub async fn list_files(app: tauri::AppHandle, distro: Option<String>, path: String) -> Result<Vec<String>, AppError> {
    let args = files::ls_files_args(distro.as_deref(), &path)?;
    let output = wslcmd::query_async(&app, "list_files", args, None).await?;
    if !output.status.success() {
        let stderr = wslcmd::failure(&app, "list_files", &output);
        return Err(if git::is_command_missing(output.status.code()) {
            "WSL に git が見つからないので一覧を出せません。左の一覧の「ファイル」から開いてください".into()
        } else if stderr.contains("not a git repository") {
            "git のリポジトリではないので一覧を出せません。左の一覧の「ファイル」から開いてください".into()
        } else {
            stderr.into()
        });
    }
    Ok(files::parse_ls_files(&output.stdout))
}

/// worktree の中を全文検索する（git のリポジトリは `git grep --untracked`、git でないフォルダは `--no-index`、
/// git がなければ `grep -r`）。結果の数と行の長さには上限がある
#[tauri::command]
pub async fn search_text(
    app: tauri::AppHandle,
    distro: Option<String>,
    path: String,
    query: SearchQuery,
) -> Result<SearchResult, AppError> {
    let args = files::search_args(distro.as_deref(), &path, &query)?;
    let output = wslcmd::run_async(args, Some(files::SEARCH_SCRIPT), wslcmd::QUERY_TIMEOUT).await?;
    if output.status.code() == Some(files::SEARCH_NO_DIR) {
        return Err(AppError::not_found(format!("探す場所が見つかりません: {path}")));
    }
    if !output.status.success() {
        return Err(
            wslcmd::failure_or(&app, "search_text", &output, |status| format!("検索できません（{status}）")).into()
        );
    }
    Ok(files::parse_search(&output.stdout))
}

/// worktree の変更（HEAD との差）
#[tauri::command]
pub async fn git_changes(app: tauri::AppHandle, distro: Option<String>, path: String) -> Result<Vec<Change>, AppError> {
    let args = files::changes_args(distro.as_deref(), &path)?;
    let output = wslcmd::query_async(&app, "git_changes", args, None).await?;
    if !output.status.success() {
        return Err(wslcmd::failure(&app, "git_changes", &output).into());
    }
    Ok(files::parse_changes(&output.stdout))
}

/// ブランチの変更（既定のブランチとの分岐点から、今の作業ツリーまでの差）。比べる相手がないときは None
#[tauri::command]
pub async fn git_branch_changes(
    app: tauri::AppHandle,
    distro: Option<String>,
    path: String,
) -> Result<Option<BranchChanges>, AppError> {
    let args = files::branch_changes_args(distro.as_deref(), &path)?;
    let output = wslcmd::query_async(&app, "git_branch_changes", args, Some(files::BRANCH_CHANGES_SCRIPT)).await?;
    if !output.status.success() {
        return Err(wslcmd::failure(&app, "git_branch_changes", &output).into());
    }
    Ok(files::parse_branch_changes(&output.stdout)?)
}

/// rev（`HEAD` かコミットのハッシュ）のときのファイルの中身。そのときになかった（追加したファイル・コミットがない）ときは None。
/// rev のコミットそのものがないときは not_found、ファイルはあるのに中身を読めないときはエラー
#[tauri::command]
pub async fn git_show_text(
    app: tauri::AppHandle,
    distro: Option<String>,
    worktree: String,
    rev: String,
    path: String,
) -> Result<Option<String>, AppError> {
    let args = files::show_args(distro.as_deref(), &worktree, &rev, &path)?;
    let output = wslcmd::query_async(&app, "git_show_text", args, None).await?;
    // コミットそのものがないときは、ファイルがなかった（全体が追加）と見せないようエラーにする
    if output.status.code() == Some(files::SHOW_NO_COMMIT) {
        return Err(AppError::not_found(
            "比べるコミットが見つかりません（履歴を書き換えたのかもしれません）。変更の一覧から差分を開き直してください",
        ));
    }
    // そのコミットにファイルがなかった（追加したファイル）
    if output.status.code() == Some(files::SHOW_NO_FILE) {
        return Ok(None);
    }
    if output.status.code() == Some(files::SHOW_TOO_LARGE) {
        let bytes = String::from_utf8_lossy(&output.stdout).trim().parse().unwrap_or(MAX_BYTES + 1);
        return Err(files::too_large(bytes));
    }
    // ファイルはあるのに読めない（オブジェクトが欠けているなど）。なかったとは見せずにエラーにする
    if !output.status.success() {
        return Err(wslcmd::failure_or(&app, "git_show_text", &output, |status| {
            format!("比べる側の中身を読めません（{status}）")
        })
        .into());
    }
    if output.stdout.len() as u64 > MAX_BYTES {
        return Err(files::too_large(output.stdout.len() as u64));
    }
    if files::is_binary(&output.stdout) {
        return Err("バイナリのファイルは表示できません".into());
    }
    Ok(Some(String::from_utf8_lossy(&output.stdout).into_owned()))
}

/// 破棄（か確認の前の調べ）を 1 回の `wsl.exe` で動かす。count は対象の数（多いほど長く待つ）
fn run_discard(distro: Option<&str>, worktree: &str, input: String, count: usize) -> Result<Output, AppError> {
    let args = files::discard_args(distro, worktree)?;
    let timeout = wslcmd::QUERY_TIMEOUT + Duration::from_secs(5) * u32::try_from(count).unwrap_or(u32::MAX);
    Ok(wslcmd::run_partial(args, Cow::Owned(input.into_bytes()), timeout)?)
}

/// 確認している間に、破棄する対象の状態を覚える。対象の順に照合する値を返し、1 件でも調べられなければ失敗にする
#[tauri::command]
pub async fn git_prepare_discard(
    app: tauri::AppHandle,
    distro: Option<String>,
    worktree: String,
    changes: Vec<Change>,
) -> Result<Vec<String>, AppError> {
    crate::system::blocking::blocking(move || {
        files::prepare_discards(&changes, |input| run_discard(distro.as_deref(), &worktree, input, changes.len()))
            .inspect_err(|_| log::write(&app, "git_prepare_discard: 失敗"))
    })
    .await
}

/// 確認した変更を破棄し、対象の順に、破棄できなかった理由（できたら None）を返す。確認したときから対象が変わっていれば、
/// その 1 件を stale で止めて残りを続ける。snapshots は [`git_prepare_discard`] の値（changes と同じ順）
#[tauri::command]
pub async fn git_discard(
    app: tauri::AppHandle,
    distro: Option<String>,
    worktree: String,
    changes: Vec<Change>,
    snapshots: Vec<String>,
) -> Result<Vec<Option<AppError>>, AppError> {
    if changes.len() != snapshots.len() {
        return Err(AppError::stale("破棄の確認情報がありません。もう一度確かめてください"));
    }
    crate::system::blocking::blocking(move || {
        let targets: Vec<(Change, String)> = changes.into_iter().zip(snapshots).collect();
        let errors = files::discard_changes(
            &targets,
            |input| run_discard(distro.as_deref(), &worktree, input, targets.len()),
            || std::thread::sleep(git::LOCK_RETRY_WAIT),
        );
        let failed = errors.iter().flatten().count();
        if failed > 0 {
            log::write(&app, &format!("git_discard: {failed} 件失敗"));
        }
        Ok(errors)
    })
    .await
}
