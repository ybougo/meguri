//! ターミナルのリンクを既定のブラウザで開く。

use meguri_core::apps;
use meguri_core::error::AppError;

/// http・https の URL を既定のブラウザで開く（Windows の ShellExecute）。ほかの形式は開かない
#[tauri::command]
pub fn open_url(url: String) -> Result<(), AppError> {
    let url = apps::check_web_url(&url)?;
    Ok(open(url)?)
}

#[cfg(windows)]
fn open(url: &str) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (verb, file) = (wide("open"), wide(url));
    // SAFETY: どちらも NUL で終わる UTF-16 の文字列で、呼び出しの間だけ使われる
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    // 32 以下はエラー（ShellExecute の決まり）
    if result as isize <= 32 {
        return Err(format!("ブラウザで開けません（ShellExecute: {}）", result as isize));
    }
    Ok(())
}

#[cfg(not(windows))]
fn open(_url: &str) -> Result<(), String> {
    Err("ブラウザで開くのは Windows だけです".into())
}
