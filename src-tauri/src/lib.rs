mod commands;
mod system;

use commands::{attention, browser, chief, clipboard, explorer, files, folders, git, pty, settings, startup};
use system::window_state;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    system::startup::begin();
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
            clipboard::clipboard_sequence,
            clipboard::clipboard_paste_image,
            chief::chief_open,
            chief::chief_poll,
            chief::chief_write,
            chief::chief_load,
            chief::chief_usage,
            chief::chief_close,
            files::read_text_file,
            files::write_text_file,
            files::replace_text_file,
            files::real_path,
            files::file_mtime,
            files::file_stamp,
            files::list_dir,
            files::list_files,
            files::search_text,
            files::git_changes,
            files::git_branch_changes,
            files::git_show_text,
            files::git_prepare_discard,
            files::git_discard,
            folders::wsl_home,
            folders::pick_directory,
            folders::dropped_paths,
            git::repo_status,
            git::repo_fetch,
            git::repo_pull_requests,
            git::repo_op,
            git::open_in_gitkraken,
            git::gitkraken_available,
            settings::load_settings,
            settings::save_settings,
            browser::open_url,
            explorer::reveal_in_explorer,
            attention::alert_unseen,
            startup::log_startup,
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
