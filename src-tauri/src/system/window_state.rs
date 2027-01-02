//! ウィンドウの位置・大きさ・最大化。閉じるときに保存し、次に起動したときに戻す。
//!
//! 画面側の設定（settings.json）は画面が丸ごと書き直すので、別のファイルに Rust 側だけで持つ。
//! 最大化する前の大きさが要るので、Windows の `GetWindowPlacement` / `SetWindowPlacement` で読み書きする。
//! ウィンドウは隠して作り（tauri.conf.json の `visible: false`）、戻してから出す（既定の大きさで一度出てから動かないように）。

use crate::system::log;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::Manager;

/// 最大化していないときの外枠（物理ピクセル、作業領域の座標）と、最大化していたか
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
struct Placement {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    maximized: bool,
}

fn state_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("window.json"))
}

/// 保存した位置・大きさに戻してから出す。保存がない・どの画面にも重ならないときは既定の位置・大きさで出す
pub fn restore_and_show(window: &tauri::WebviewWindow) {
    let app = window.app_handle();
    let saved = state_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str::<Placement>(&t).ok());
    if let Some(p) = saved
        && imp::apply(window, p)
        && p.maximized
    {
        let _ = window.maximize();
    }
    if let Err(e) = window.show() {
        log::write(app, &format!("window: 表示できません: {e}"));
    }
}

/// 今の位置・大きさを保存する（最小化しているときは、戻したときの形を保存する）
pub fn save(window: &tauri::Window) {
    let app = window.app_handle();
    let (Some(path), Some(p)) = (state_path(app), imp::read(window)) else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let json = serde_json::to_string_pretty(&p).unwrap_or_default();
    if let Err(e) = std::fs::write(&path, json) {
        log::write(app, &format!("window: 保存失敗: {e}"));
    }
}

#[cfg(windows)]
mod imp {
    use super::Placement;
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Gdi::{MONITOR_DEFAULTTONULL, MonitorFromRect};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowPlacement, SW_HIDE, SW_SHOWMAXIMIZED, SW_SHOWMINIMIZED, SetWindowPlacement, WINDOWPLACEMENT,
        WPF_RESTORETOMAXIMIZED,
    };

    fn placement(hwnd: HWND) -> Option<WINDOWPLACEMENT> {
        // SAFETY: WINDOWPLACEMENT は数値だけの構造体で、0 埋めは正しい値
        let mut wp: WINDOWPLACEMENT = unsafe { std::mem::zeroed() };
        wp.length = size_of::<WINDOWPLACEMENT>() as u32;
        // SAFETY: wp は length を設定した WINDOWPLACEMENT で、呼び出しの間ここにある
        (unsafe { GetWindowPlacement(hwnd, &mut wp) } != 0).then_some(wp)
    }

    pub fn read(window: &tauri::Window) -> Option<Placement> {
        let wp = placement(window.hwnd().ok()?.0 as HWND)?;
        let r = wp.rcNormalPosition;
        let maximized = wp.showCmd == SW_SHOWMAXIMIZED as u32
            || (wp.showCmd == SW_SHOWMINIMIZED as u32 && wp.flags & WPF_RESTORETOMAXIMIZED != 0);
        Some(Placement { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, maximized })
    }

    /// 最大化していないときの外枠を、隠したまま設定する。どの画面にも重ならない（画面の構成が変わった）ときは何もしない
    pub fn apply(window: &tauri::WebviewWindow, p: Placement) -> bool {
        let Ok(handle) = window.hwnd() else { return false };
        let hwnd = handle.0 as HWND;
        if p.width <= 0 || p.height <= 0 {
            return false;
        }
        let rect = RECT { left: p.x, top: p.y, right: p.x + p.width, bottom: p.y + p.height };
        // SAFETY: rect はこの関数の中の RECT で、呼び出しの間だけ読まれる
        if unsafe { MonitorFromRect(&rect, MONITOR_DEFAULTTONULL) }.is_null() {
            return false;
        }
        let Some(mut wp) = placement(hwnd) else { return false };
        wp.flags = 0;
        wp.showCmd = SW_HIDE as u32;
        wp.rcNormalPosition = rect;
        // SAFETY: hwnd は自分のウィンドウ、wp は GetWindowPlacement で取った値を書き換えたもの
        unsafe { SetWindowPlacement(hwnd, &wp) != 0 }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::Placement;

    pub fn read(_: &tauri::Window) -> Option<Placement> {
        None
    }

    pub fn apply(_: &tauri::WebviewWindow, _: Placement) -> bool {
        false
    }
}
