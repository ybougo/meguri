//! クリップボードの読み書き（ターミナルのコピー・貼り付け、コミットやブランチ名のコピー）。
//!
//! WebView2 の `navigator.clipboard.readText` は権限の確認が出ることがあるので、Windows の API で直接扱う。
//! 内容はログに書かない。

use meguri_core::error::AppError;

/// クリップボードの文字。文字がない（画像だけなど）ときは None
#[tauri::command]
pub async fn clipboard_read_text() -> Result<Option<String>, AppError> {
    crate::system::blocking::blocking(|| Ok(read()?)).await
}

/// クリップボードの変更番号（書かれるたびに増える）。同じ文字を書き直しても変わるので、中のプログラムが選んだ範囲を
/// クリップボードに書いたかを確かめるのに使う。分からない（Windows 以外）ときは None
#[tauri::command]
pub fn clipboard_sequence() -> Option<u32> {
    #[cfg(windows)]
    {
        // SAFETY: 引数を取らず、呼んだスレッドの状態にもよらない
        let sequence = unsafe { windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber() };
        (sequence != 0).then_some(sequence)
    }
    #[cfg(not(windows))]
    {
        None
    }
}

#[tauri::command]
pub async fn clipboard_write_text(text: String) -> Result<(), AppError> {
    crate::system::blocking::blocking(move || Ok(write(&text)?)).await
}

#[cfg(windows)]
fn read() -> Result<Option<String>, String> {
    let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    match cb.get_text() {
        Ok(text) => Ok(Some(text)),
        Err(arboard::Error::ContentNotAvailable) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(windows)]
fn write(text: &str) -> Result<(), String> {
    arboard::Clipboard::new().and_then(|mut cb| cb.set_text(text)).map_err(|e| e.to_string())
}

#[cfg(not(windows))]
fn read() -> Result<Option<String>, String> {
    Err("クリップボードは Windows 版だけで使えます".into())
}

#[cfg(not(windows))]
fn write(_: &str) -> Result<(), String> {
    Err("クリップボードは Windows 版だけで使えます".into())
}
