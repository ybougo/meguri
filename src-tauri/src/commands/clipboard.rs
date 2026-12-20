//! クリップボードの読み書き（ターミナルのコピー・貼り付け、コミットやブランチ名のコピー）。
//!
//! WebView2 の `navigator.clipboard.readText` は権限の確認が出ることがあるので、Windows の API で直接扱う。
//! 内容はログに書かない。

use crate::system::wslcmd;
use meguri_core::error::AppError;
use meguri_core::files::paste;
use std::borrow::Cow;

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

/// クリップボードの画像を PNG にして、ディストリビューションの一時フォルダ（[`paste::PASTE_DIR`]）に置き、そのパスを
/// ターミナルに貼る文にして返す（引用して最後に空白を足す）。画像がなければ None
#[tauri::command]
pub async fn clipboard_paste_image(distro: Option<String>) -> Result<Option<String>, AppError> {
    let Some(png) = crate::system::blocking::blocking(|| Ok(read_image_png()?)).await? else { return Ok(None) };
    let millis = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let args = paste::paste_image_args(distro.as_deref(), &paste::paste_name(millis))?;
    let output = crate::system::blocking::blocking(move || {
        Ok(wslcmd::run_input(args, Some(Cow::Owned(png)), wslcmd::QUERY_TIMEOUT)?)
    })
    .await?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        return Err(format!("画像をファイルにできません: {stderr}").into());
    }
    paste::pasted_text(&output.stdout)
        .map(Some)
        .ok_or_else(|| AppError::from("画像を置いたパスを読み取れません".to_owned()))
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

/// クリップボードの画像を PNG にしたもの。画像がなければ None
#[cfg(windows)]
fn read_image_png() -> Result<Option<Vec<u8>>, String> {
    let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    let image = match cb.get_image() {
        Ok(image) => image,
        Err(arboard::Error::ContentNotAvailable) => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    let width = u32::try_from(image.width).map_err(|e| e.to_string())?;
    let height = u32::try_from(image.height).map_err(|e| e.to_string())?;
    let mut png = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
        writer.write_image_data(&image.bytes).map_err(|e| e.to_string())?;
    }
    Ok(Some(png))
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
fn read_image_png() -> Result<Option<Vec<u8>>, String> {
    Err("クリップボードは Windows 版だけで使えます".into())
}

#[cfg(not(windows))]
fn write(_: &str) -> Result<(), String> {
    Err("クリップボードは Windows 版だけで使えます".into())
}
