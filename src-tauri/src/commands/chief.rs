//! チーフ・担当の CLI との受け渡し（[`meguri_core::chief`]）。中身はログに書かない。

use crate::system::wslcmd;
use meguri_core::chief::{self, ChiefBox, ChiefFile, ChiefPoll};
use meguri_core::error::AppError;
use meguri_core::usage::{self, TokenUsage, UsageSession};
use std::borrow::Cow;

/// 受け渡しのフォルダを用意し（`places` はエージェントが作業する場所）、CLI が動かすスクリプトと合わせてパスを返す
#[tauri::command]
pub async fn chief_open(
    app: tauri::AppHandle,
    distro: Option<String>,
    id: String,
    places: Vec<String>,
) -> Result<ChiefBox, AppError> {
    let args = chief::open_args(distro.as_deref(), &id, &places)?;
    let output = wslcmd::run_async(args, Some(chief::AGENT_SCRIPT), wslcmd::QUERY_TIMEOUT).await?;
    if !output.status.success() {
        return Err(wslcmd::failure(&app, "チーフの受け渡しの用意", &output).into());
    }
    chief::parse_open(&String::from_utf8_lossy(&output.stdout))
}

/// CLI からの知らせを待って返す（届かなければ、しばらくして空で返る）
#[tauri::command]
pub async fn chief_poll(
    app: tauri::AppHandle,
    distro: Option<String>,
    id: String,
    done: Vec<String>,
    unread: u32,
) -> Result<ChiefPoll, AppError> {
    let args = chief::poll_args(distro.as_deref(), &id, &done, unread)?;
    let output = wslcmd::run_async(args, None, wslcmd::QUERY_TIMEOUT).await?;
    if !output.status.success() {
        return Err(wslcmd::failure(&app, "チーフの知らせの受け取り", &output).into());
    }
    chief::parse_poll(&output.stdout)
}

/// CLI に渡すファイル（指示文・依頼文・チーフへの知らせ）を置く
#[tauri::command]
pub async fn chief_write(
    app: tauri::AppHandle,
    distro: Option<String>,
    id: String,
    files: Vec<ChiefFile>,
) -> Result<(), AppError> {
    let args = chief::write_args(distro.as_deref(), &id)?;
    let input = chief::write_input(&files)?;
    let output = crate::system::blocking::blocking(move || {
        Ok(wslcmd::run_input(args, Some(Cow::Owned(input)), wslcmd::QUERY_TIMEOUT)?)
    })
    .await?;
    if output.status.success() {
        Ok(())
    } else {
        Err(wslcmd::failure(&app, "チーフへの受け渡し", &output).into())
    }
}

/// 依頼の記録を読む（なければ空）
#[tauri::command]
pub async fn chief_load(app: tauri::AppHandle, distro: Option<String>, id: String) -> Result<String, AppError> {
    let args = chief::load_args(distro.as_deref(), &id)?;
    let output = wslcmd::run_async(args, None, wslcmd::QUERY_TIMEOUT).await?;
    if !output.status.success() {
        return Err(wslcmd::failure(&app, "チーフの依頼の記録の読み込み", &output).into());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// 会話ごとに使ったトークン数を読む（記録の見つからない会話は含まない）
#[tauri::command]
pub async fn chief_usage(
    app: tauri::AppHandle,
    distro: Option<String>,
    sessions: Vec<UsageSession>,
) -> Result<Vec<TokenUsage>, AppError> {
    let args = usage::args(distro.as_deref(), &sessions)?;
    let output = wslcmd::run_async(args, None, wslcmd::QUERY_TIMEOUT).await?;
    if !output.status.success() {
        return Err(wslcmd::failure(&app, "トークン数の読み取り", &output).into());
    }
    usage::parse(&output.stdout)
}

/// 受け渡しのフォルダを消す
#[tauri::command]
pub async fn chief_close(app: tauri::AppHandle, distro: Option<String>, id: String) -> Result<(), AppError> {
    let args = chief::close_args(distro.as_deref(), &id)?;
    let output = wslcmd::run_async(args, None, wslcmd::QUERY_TIMEOUT).await?;
    if output.status.success() {
        Ok(())
    } else {
        Err(wslcmd::failure(&app, "チーフの記録の削除", &output).into())
    }
}
