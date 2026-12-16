//! ほかのアプリのウィンドウを前に出す。
//!
//! WSLg のウィンドウは Windows 上ではリモートデスクトップ（msrdc）のウィンドウなので、WSL 側のアプリが自分で
//! 前に出ようとしても Windows に止められる。操作した直後の Meguri は前面にいて、ほかのウィンドウを前に出せる。

use std::time::{Duration, Instant};

/// タイトルが `matches` に合う見えているウィンドウを、`wait` の間探して前に出す。出せたら true
pub fn bring_to_front(matches: impl Fn(&str) -> bool, wait: Duration) -> bool {
    let started = Instant::now();
    loop {
        if imp::raise_first(&matches) {
            return true;
        }
        if started.elapsed() >= wait {
            return false;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

#[cfg(windows)]
mod imp {
    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowTextW, IsIconic, IsWindowVisible, SW_RESTORE, SetForegroundWindow, ShowWindow,
    };

    unsafe extern "system" fn collect(hwnd: HWND, lparam: LPARAM) -> i32 {
        // SAFETY: lparam は raise_first の Vec を指す。EnumWindows はこの関数を同じスレッドで呼ぶ
        let list = unsafe { &mut *(lparam as *mut Vec<(HWND, String)>) };
        // SAFETY: hwnd は EnumWindows が渡した、列挙中のウィンドウ
        if unsafe { IsWindowVisible(hwnd) } == 0 {
            return 1;
        }
        let mut buf = [0u16; 512];
        // SAFETY: buf はこの関数の中にあり、渡した長さ（buf.len()）より多くは書かれない
        let n = unsafe { GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
        if n > 0 {
            list.push((hwnd, String::from_utf16_lossy(&buf[..n as usize])));
        }
        1
    }

    pub fn raise_first(matches: &dyn Fn(&str) -> bool) -> bool {
        let mut list: Vec<(HWND, String)> = Vec::new();
        // SAFETY: collect は lparam を Vec<(HWND, String)> として使う。list は EnumWindows が戻るまでここにある
        unsafe { EnumWindows(Some(collect), &mut list as *mut _ as LPARAM) };
        let Some((hwnd, _)) = list.into_iter().find(|(_, title)| matches(title)) else { return false };
        // SAFETY: hwnd は列挙したウィンドウのハンドル。その後に閉じられていても、API が失敗するだけで壊れない
        unsafe {
            if IsIconic(hwnd) != 0 {
                ShowWindow(hwnd, SW_RESTORE);
            }
            SetForegroundWindow(hwnd);
        }
        true
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn raise_first(_: &dyn Fn(&str) -> bool) -> bool {
        false
    }
}
