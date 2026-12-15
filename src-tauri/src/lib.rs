mod attention;
mod browser;
mod clipboard;
mod explorer;
mod files;
mod focus;
mod folders;
mod git;
mod log;
mod pty;
mod settings;
mod window_state;
mod wslcmd;

use tauri::Manager;

/// 待つ処理（ファイル・クリップボード・`wsl.exe`）を、画面のスレッドや非同期の処理を止めないよう別のスレッドで動かす
pub(crate) async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(pty::Ptys::default())
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                window_state::restore_and_show(&window);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                window_state::save(window);
            }
        })
        .invoke_handler(tauri::generate_handler![
            pty::pty_open,
            pty::pty_preset_commands,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            pty::pty_kill_all,
            clipboard::clipboard_read_text,
            clipboard::clipboard_write_text,
            files::read_text_file,
            files::write_text_file,
            files::file_mtime,
            files::list_dir,
            files::list_files,
            files::git_changes,
            files::git_head_text,
            files::git_discard,
            folders::wsl_home,
            folders::pick_directory,
            git::repo_status,
            git::repo_fetch,
            git::repo_op,
            git::open_in_gitkraken,
            git::gitkraken_available,
            settings::load_settings,
            settings::save_settings,
            browser::open_url,
            explorer::reveal_in_explorer,
            attention::alert_unseen,
        ])
        .build(tauri::generate_context!())
        .expect("Tauri の初期化に失敗しました");
    app.run(|app, event| {
        if let tauri::RunEvent::Exit = event {
            // セッションは残さない。アプリを閉じたらシェルも止める
            app.state::<pty::Ptys>().kill_all();
        }
    });
}
