// リリースビルドで Windows のコンソールウィンドウを出さない
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    limit_dll_search();
    meguri_lib::run()
}

/// 名前だけで読み込む DLL を、Windows のフォルダからだけ探す。既定では作業フォルダと PATH も探すので、受け取ったリポジトリの
/// フォルダから起動すると、そこに置かれた DLL（ターミナルを開くときに探す conpty.dll など）が Meguri の中で動いてしまう
#[cfg(windows)]
fn limit_dll_search() {
    use windows_sys::Win32::System::LibraryLoader::{
        LOAD_LIBRARY_SEARCH_SYSTEM32, LOAD_LIBRARY_SEARCH_USER_DIRS, SetDefaultDllDirectories,
    };
    // SAFETY: 定数を渡すだけで、ほかのスレッドを作る前に呼ぶ
    let ok = unsafe { SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32 | LOAD_LIBRARY_SEARCH_USER_DIRS) };
    assert!(ok != 0, "DLL を探す場所を制限できません");
}

#[cfg(not(windows))]
fn limit_dll_search() {}
