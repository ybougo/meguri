mod clipboard;
mod files;
mod focus;
mod folders;
mod git;
mod log;
mod pty;
mod settings;
mod wslcmd;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(pty::Ptys::default())
        .invoke_handler(tauri::generate_handler![
            pty::pty_open,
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
        ])
        .build(tauri::generate_context!())
        .expect("Tauri の初期化に失敗しました");
    app.run(|app, event| {
        if let tauri::RunEvent::Exit = event {
            // セッションは残さない（SPEC §2）。アプリを閉じたらシェルも止める
            app.state::<pty::Ptys>().kill_all();
        }
    });
}
