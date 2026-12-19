//! 開いたファイルの実際の場所（ハンドルから引く）。

/// 開いたファイルの実際の場所（Windows の GetFinalPathNameByHandleW。`\\?\UNC\wsl.localhost\…` の形）。分からなければ None
#[cfg(windows)]
pub fn opened_path(file: &std::fs::File) -> Option<std::path::PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{FILE_NAME_NORMALIZED, GetFinalPathNameByHandleW};
    let mut buf = vec![0u16; 1024];
    loop {
        // SAFETY: handle は開いているファイルのもの。buf の長さを渡し、書かれた長さだけを読む
        let len = unsafe {
            GetFinalPathNameByHandleW(file.as_raw_handle(), buf.as_mut_ptr(), buf.len() as u32, FILE_NAME_NORMALIZED)
        } as usize;
        if len == 0 {
            return None;
        }
        if len < buf.len() {
            return Some(std::ffi::OsString::from_wide(&buf[..len]).into());
        }
        buf.resize(len + 1, 0);
    }
}

#[cfg(not(windows))]
pub fn opened_path(file: &std::fs::File) -> Option<std::path::PathBuf> {
    meguri_core::files::opened_path(file)
}
