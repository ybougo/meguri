//! 待つ処理を別のスレッドで動かす。

use meguri_core::error::AppError;

/// 待つ処理（ファイル・クリップボード・`wsl.exe`）を、画面のスレッドや非同期の処理を止めないよう別のスレッドで動かす
pub async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| AppError::other(e.to_string()))?
}
