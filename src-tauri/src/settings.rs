//! 設定。開いているリポジトリを保存し、次に起動したときに開き直す。

use crate::log;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::Manager;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// 開いているリポジトリ（上段のタブの順）
    pub repos: Vec<RepoEntry>,
    /// 最後に表示していたリポジトリ（repos の添字）
    pub active: Option<usize>,
    /// 画面の言語（"ja"・"en"）
    pub language: String,
    /// 画面の明るさ（"system"・"light"・"dark"）
    pub theme: String,
    /// 自動 fetch の間隔（分）。0 なら自動では fetch しない
    pub fetch_interval_min: u32,
    /// 左の一覧の表示（"branch"・"worktree"・"files"・"changes"）
    pub sidebar_mode: String,
    /// 左の一覧を隠している（左端に細い帯だけ出す）
    pub sidebar_hidden: bool,
    /// 左の一覧の幅（px）
    pub sidebar_width: u32,
    /// 差分の表示の形（"split"・"unified"）
    pub diff_mode: String,
    /// エージェントに頼むときに起動する CLI（"claude"・"codex"・"copilot"。最後に選んだもの）
    pub agent_cli: String,
    /// リポジトリを閉じても残す起動プリセット
    pub terminal_presets: Vec<RepoTerminalPresets>,
    /// 区画の並び（画面側の形のまま保存する。読めなければ区画 1 つで開く）
    pub layout: Option<serde_json::Value>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            repos: Vec::new(),
            active: None,
            language: "en".into(),
            theme: "system".into(),
            fetch_interval_min: 5,
            sidebar_mode: "branch".into(),
            sidebar_hidden: false,
            sidebar_width: 300,
            diff_mode: "split".into(),
            agent_cli: "claude".into(),
            terminal_presets: Vec::new(),
            layout: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RepoEntry {
    /// None なら既定のディストリビューション
    pub distro: Option<String>,
    /// WSL 側のパス（git ならメインの作業ツリー）
    pub path: String,
    /// 最後に選んでいた worktree のパス
    #[serde(default)]
    pub selected: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RepoTerminalPresets {
    pub distro: Option<String>,
    pub path: String,
    pub presets: Vec<TerminalPreset>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TerminalPreset {
    pub name: String,
    pub command: String,
}

fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join("settings.json"))
}

/// 保存した設定。初めて起動したとき（ファイルがないとき）は None
#[tauri::command(async)]
pub fn load_settings(app: tauri::AppHandle) -> Option<Settings> {
    let path = settings_path(&app).ok()?;
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => migrate_legacy(&app, &path)?,
        Err(e) => {
            log::write(&app, &format!("settings: 読み込み失敗（既定値を使用）: {e}"));
            return Some(Settings::default());
        }
    };
    match serde_json::from_str(&text) {
        Ok(s) => Some(s),
        Err(e) => {
            log::write(&app, &format!("settings: 解析失敗（既定値を使用）: {e}"));
            Some(Settings::default())
        }
    }
}

/// 旧名（Mimamori。識別子 `dev.mimamori.app`）のときの設定ファイル
const LEGACY_DIR: &str = "dev.mimamori.app";

/// 新しい場所に設定がなく、旧名のときの設定があれば、それを新しい場所に写して返す
fn migrate_legacy(app: &tauri::AppHandle, path: &std::path::Path) -> Option<String> {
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
pub fn save_settings(app: tauri::AppHandle, settings: Settings) -> Result<(), String> {
    let _saving = SAVING.lock().unwrap_or_else(|e| e.into_inner());
    let path = settings_path(&app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    // 書きかけのファイルを読まないよう、一時ファイルに書いてから置き換える
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json).and_then(|_| std::fs::rename(&tmp, &path)).map_err(|e| {
        log::write(&app, &format!("settings: 保存失敗: {e}"));
        e.to_string()
    })
}
