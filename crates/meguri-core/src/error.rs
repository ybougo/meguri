//! 画面に返すエラー。画面は種類（`code`）で見分け、文（`message`）は表示にだけ使う
//! （文は表示言語や git の版で変わるので、文の中身で判定しない）。
//!
//! いちばん下の層なので、ほかのモジュールを使わない（ほかのエラーからの変換は、それぞれのモジュールに置く）。

use serde::Serialize;
use std::fmt;

/// エラーの種類
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    /// ファイル・フォルダがない（消えた・名前が変わった）
    NotFound,
    /// 保存しようとしたファイルが、開いた後にほかで書き換えられていた
    Conflict,
    /// 確認した後に状態（ブランチ・HEAD・変更の種類）が変わったので、操作をやめた
    Stale,
    /// 書き換えの途中で失敗した（中身が変わったかもしれない）
    Incomplete,
    /// それ以外（文を出すだけ）
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(export))]
pub struct AppError {
    pub code: ErrorCode,
    pub message: String,
}

impl AppError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::NotFound, message)
    }

    pub fn incomplete(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Incomplete, message)
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Conflict, message)
    }

    pub fn stale(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Stale, message)
    }

    pub fn other(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Other, message)
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for AppError {}

impl From<String> for AppError {
    fn from(message: String) -> Self {
        Self::other(message)
    }
}

impl From<&str> for AppError {
    fn from(message: &str) -> Self {
        Self::other(message)
    }
}
