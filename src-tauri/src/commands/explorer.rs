//! WSL のフォルダ・ファイルを Windows のエクスプローラーで開く。

use meguri_core::error::AppError;
use meguri_core::files;

/// エクスプローラーで開く。select ならファイル（フォルダ）のある場所を開き、それを選んだ状態にする
#[tauri::command(async)]
pub fn reveal_in_explorer(distro: String, path: String, select: bool) -> Result<(), AppError> {
    let unc = files::unc_path(&distro, &path)?;
    // explorer.exe は引数を自分で読むので、引用符を含むパスは渡さない（WSL では名前に使えるが、Windows からは開けない）
    if unc.contains('"') {
        return Err("このパスはエクスプローラーで開けません".into());
    }
    if select {
        return Ok(show_selected(&unc)?);
    }
    // 画面がフォルダとして出した後に、同じ名前のファイルに差し替えられていることがあるので、開く直前に確かめる
    if !std::fs::metadata(&unc).is_ok_and(|m| m.is_dir()) {
        return Err("フォルダではないので、エクスプローラーで開けません".into());
    }
    Ok(open_folder(unc)?)
}

#[cfg(windows)]
fn show_selected(unc: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    // PATH や作業フォルダの同名のプログラムを拾わないよう、Windows のフォルダの explorer.exe を指す
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let program = std::path::Path::new(&root).join("explorer.exe");
    // `/select,"<path>"` は 1 つの引数として書く必要がある（標準の引用のしかただと explorer.exe が読めない）。
    // explorer.exe の終了コードは成功しても 0 にならないので、起動できたかだけを見る
    std::process::Command::new(program)
        .raw_arg(format!("/select,\"{unc}\""))
        .spawn()
        .map(drop)
        .map_err(|e| format!("エクスプローラーを起動できません: {e}"))
}

/// フォルダを開く。`explorer.exe <パス>` はファイルを渡すと関連付けられたプログラムで動かすので使わず、フォルダにしかない
/// 操作（explore）を指定する
#[cfg(windows)]
fn open_folder(unc: String) -> Result<(), String> {
    use windows_sys::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize};
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let run = move || {
        let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
        let (verb, folder) = (wide("explore"), wide(&unc));
        // SAFETY: COM の初期化と後始末はこのスレッドの中で対にする。文字列はどちらも NUL で終わる UTF-16 で、
        // 呼び出しの間だけ使われる
        unsafe {
            let com = CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32);
            let result = ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                folder.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            ) as isize;
            if com >= 0 {
                CoUninitialize();
            }
            result
        }
    };
    // ShellExecute は COM を STA で使うので、ほかの使い方をしているかもしれないスレッドでは呼ばない
    let result = std::thread::spawn(run).join().map_err(|_| "エクスプローラーを起動できません".to_owned())?;
    // 32 以下はエラー（ShellExecute の決まり）
    if result <= 32 {
        return Err(format!("エクスプローラーで開けません（ShellExecute: {result}）"));
    }
    Ok(())
}

#[cfg(not(windows))]
fn show_selected(_unc: &str) -> Result<(), String> {
    Err("エクスプローラーで開くのは Windows だけです".into())
}

#[cfg(not(windows))]
fn open_folder(_unc: String) -> Result<(), String> {
    Err("エクスプローラーで開くのは Windows だけです".into())
}
