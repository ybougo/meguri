//! WSL のフォルダ・ファイルを Windows のエクスプローラーで開く。

use meguri_core::error::AppError;
use meguri_core::files;

/// エクスプローラーで開く。select ならファイル（フォルダ）のある場所を開き、それを選んだ状態にする
#[tauri::command]
pub fn reveal_in_explorer(distro: String, path: String, select: bool) -> Result<(), AppError> {
    let unc = files::unc_path(&distro, &path).map_err(|e| e.to_string())?;
    // explorer.exe は引数を自分で読むので、引用符を含むパスは渡さない（WSL では名前に使えるが、Windows からは開けない）
    if unc.contains('"') {
        return Err("このパスはエクスプローラーで開けません".into());
    }
    Ok(spawn(&unc, select)?)
}

#[cfg(windows)]
fn spawn(unc: &str, select: bool) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    // PATH や作業フォルダの同名のプログラムを拾わないよう、Windows のフォルダの explorer.exe を指す
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let program = std::path::Path::new(&root).join("explorer.exe");
    // `/select,"<path>"` は 1 つの引数として書く必要がある（標準の引用のしかただと explorer.exe が読めない）
    let arg = if select { format!("/select,\"{unc}\"") } else { format!("\"{unc}\"") };
    // explorer.exe の終了コードは成功しても 0 にならないので、起動できたかだけを見る
    std::process::Command::new(program)
        .raw_arg(arg)
        .spawn()
        .map(drop)
        .map_err(|e| format!("エクスプローラーを起動できません: {e}"))
}

#[cfg(not(windows))]
fn spawn(_unc: &str, _select: bool) -> Result<(), String> {
    Err("エクスプローラーで開くのは Windows だけです".into())
}
