//! Windows の設定から読む値（WSL の既定のディストリビューション）。

/// WSL の既定のディストリビューションの名前（`HKCU\Software\Microsoft\Windows\CurrentVersion\Lxss` の
/// `DefaultDistribution` が指すものの `DistributionName`）。分からなければ None
#[cfg(windows)]
pub fn default_distro() -> Option<String> {
    const LXSS: &str = r"Software\Microsoft\Windows\CurrentVersion\Lxss";
    let guid = read_user_string(LXSS, "DefaultDistribution")?;
    read_user_string(&format!(r"{LXSS}\{guid}"), "DistributionName")
}

#[cfg(not(windows))]
pub fn default_distro() -> Option<String> {
    None
}

/// HKEY_CURRENT_USER の文字列の値。なければ None
#[cfg(windows)]
fn read_user_string(key: &str, value: &str) -> Option<String> {
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_SZ, RegGetValueW};
    let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (key, value) = (wide(key), wide(value));
    let mut buf = vec![0u16; 512];
    let mut size = (buf.len() * 2) as u32;
    // SAFETY: key と value は NUL で終わる UTF-16 の文字列。buf の大きさ（バイト）を size で渡す
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            buf.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if status != 0 {
        return None;
    }
    let len = (size as usize / 2).min(buf.len());
    let text = String::from_utf16(&buf[..len]).ok()?;
    let text = text.trim_end_matches('\0').trim();
    (!text.is_empty()).then(|| text.to_owned())
}
