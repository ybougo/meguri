//! 設定。開いているリポジトリを保存し、次に起動したときに開き直す。形と読み方は `meguri_core::settings`。

use crate::system::log;
use meguri_core::error::AppError;
use meguri_core::settings::{self, Settings};
use std::path::{Path, PathBuf};
use tauri::Manager;

fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf, AppError> {
    Ok(app.path().app_config_dir().map_err(|e| AppError::other(e.to_string()))?.join("settings.json"))
}

/// 保存した設定。初めて起動したとき（ファイルがないとき）は None。
///
/// 読めない項目があったときは、その項目だけ既定値にし、上書きで消える前に元のファイルを退避する。
/// ファイルを読めない（ロックされているなど）ときはエラーにする（既定値を返すと、画面がそれを保存して設定を消すため）
#[tauri::command(async)]
pub fn load_settings(app: tauri::AppHandle) -> Result<Option<Settings>, AppError> {
    let path = settings_path(&app)?;
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => match migrate_legacy(&app, &path) {
            Some(text) => text,
            None => return Ok(None),
        },
        Err(e) => {
            log::write(&app, &format!("settings: 読み込み失敗: {e}"));
            return Err(AppError::other(format!("設定を読み込めません: {e}")));
        }
    };
    match settings::parse(&text) {
        Ok(loaded) => {
            if !loaded.dropped.is_empty() {
                let backup = back_up(&path)?;
                log::write(
                    &app,
                    &format!(
                        "settings: 読めない項目を既定値にしました（{}）。元は {backup:?}",
                        loaded.dropped.join(", ")
                    ),
                );
            }
            Ok(Some(loaded.settings))
        }
        Err(e) => {
            let backup = back_up(&path)?;
            log::write(&app, &format!("settings: 解析失敗（既定値を使用。元は {backup:?}）: {e}"));
            Ok(Some(Settings::default()))
        }
    }
}

/// 読めなかった設定ファイルを `settings.json.bad-<UNIX 時刻>` に写す。写せなければエラー（上書きして消さないように）
fn back_up(path: &Path) -> Result<PathBuf, AppError> {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let backup = path.with_extension(format!("json.bad-{secs}"));
    std::fs::copy(path, &backup).map_err(|e| AppError::other(format!("読めない設定ファイルを退避できません: {e}")))?;
    Ok(backup)
}

/// 旧名（Mimamori。識別子 `dev.mimamori.app`）のときの設定ファイル
const LEGACY_DIR: &str = "dev.mimamori.app";

/// 新しい場所に設定がなく、旧名のときの設定があれば、それを新しい場所に写して返す
fn migrate_legacy(app: &tauri::AppHandle, path: &Path) -> Option<String> {
    let legacy = path.parent()?.parent()?.join(LEGACY_DIR).join("settings.json");
    let text = std::fs::read_to_string(&legacy).ok()?;
    let copied = path.parent().map(std::fs::create_dir_all).transpose().and_then(|_| std::fs::write(path, &text));
    match copied {
        Ok(()) => log::write(app, "settings: 旧名（Mimamori）の設定を引き継ぎました"),
        Err(e) => log::write(app, &format!("settings: 旧名の設定を写せません（読み込みだけ使う）: {e}")),
    }
    Some(text)
}

/// 保存を 1 つずつ行う（同じ一時ファイルを並行して書かないように）
static SAVING: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[tauri::command(async)]
pub fn save_settings(app: tauri::AppHandle, settings: Settings) -> Result<(), AppError> {
    let _saving = SAVING.lock().unwrap_or_else(|e| e.into_inner());
    let path = settings_path(&app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| AppError::other(e.to_string()))?;
    }
    let json = serde_json::to_string_pretty(&settings).map_err(|e| AppError::other(e.to_string()))?;
    // 書きかけのファイルを読まないよう、一時ファイルに書いてから置き換える
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json).and_then(|_| std::fs::rename(&tmp, &path)).map_err(|e| {
        log::write(&app, &format!("settings: 保存失敗: {e}"));
        AppError::other(e.to_string())
    })
}
