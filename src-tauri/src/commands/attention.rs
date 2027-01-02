//! Meguri を見ていないときに、ターミナルのプログラムの状態が変わったことを知らせる（タスクバーの点滅と音）。
//!
//! トースト通知は、送り主の名前をレジストリに登録しないと出せない（またはほかのアプリの名前で出る）ので使わない。

use std::sync::Mutex;
use std::time::{Duration, Instant};

/// 複数のターミナルが続けて変わっても、音はこの間隔より詰めて鳴らさない
const SOUND_GAP: Duration = Duration::from_secs(3);

static LAST_SOUND: Mutex<Option<Instant>> = Mutex::new(None);

/// ウィンドウにフォーカスがなければ、タスクバーのボタンを（Meguri を開くまで）点滅させ、通知音を鳴らす
#[tauri::command]
pub fn alert_unseen(window: tauri::WebviewWindow) {
    if window.is_focused().unwrap_or(false) {
        return;
    }
    let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
    let mut last = LAST_SOUND.lock().unwrap_or_else(|e| e.into_inner());
    if last.is_some_and(|t| t.elapsed() < SOUND_GAP) {
        return;
    }
    *last = Some(Instant::now());
    play_sound();
}

/// Windows の通知音（サウンドの設定の「通知」）。音を消していれば鳴らない。
///
/// SND_ASYNC だと名前を後で読まれることがあり、呼び出しの後に文字列を捨てると鳴らなかったので、
/// 別のスレッドで鳴り終わるまで待つ（画面は止めない）
#[cfg(windows)]
fn play_sound() {
    use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_ALIAS, SND_NODEFAULT, SND_SYNC};
    std::thread::spawn(|| {
        let alias: Vec<u16> = "Notification.Default".encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: NUL で終わる UTF-16 の文字列で、鳴り終わる（呼び出しが戻る）まで持っている
        unsafe {
            PlaySoundW(alias.as_ptr(), std::ptr::null_mut(), SND_ALIAS | SND_SYNC | SND_NODEFAULT);
        }
    });
}

#[cfg(not(windows))]
fn play_sound() {}
