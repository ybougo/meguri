//! PTY を使わない `wsl.exe` の実行（git の問い合わせ・fetch など）。

use crate::system::log;
use meguri_core::error::AppError;
use meguri_core::git;
use std::io::{Read, Write};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

/// 手元で終わる問い合わせ（状態・一覧・HEAD の中身など）を待つ時間
pub const QUERY_TIMEOUT: Duration = Duration::from_secs(30);
/// remote と通信する操作（fetch・pull など）を待つ時間
pub const NETWORK_TIMEOUT: Duration = Duration::from_secs(120);

pub async fn run_async(args: Vec<String>, stdin: Option<&'static str>, timeout: Duration) -> Result<Output, AppError> {
    crate::system::blocking::blocking(move || Ok(run(args, stdin, timeout)?)).await
}

/// 失敗したコマンドの stderr（前後の空白を除く）を返し、ログにも書く。
/// ここで動かす git の stderr にはエラー文だけが出る（ファイルの中身は出ない）
pub fn failure(app: &tauri::AppHandle, what: &str, output: &Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    log::write(app, &format!("{what}: 失敗（{}）: {stderr}", output.status));
    stderr
}

/// [`failure`] と同じ。stderr が空なら、終了の状態から `fallback` で作った文を返す
pub fn failure_or(
    app: &tauri::AppHandle,
    what: &str,
    output: &Output,
    fallback: impl FnOnce(std::process::ExitStatus) -> String,
) -> String {
    let stderr = failure(app, what, output);
    if stderr.is_empty() { fallback(output.status) } else { stderr }
}

/// git を動かす。ほかの git が index のロックを持っていて失敗したときは、少し待ってやり直す。
/// make_args はやり直すたびに呼ぶので、前提はその中で毎回調べ直す（`meguri_core::git::retry_while_index_locked`）
pub fn run_waiting_lock(
    mut make_args: impl FnMut() -> Result<Vec<String>, AppError>,
    timeout: Duration,
) -> Result<Output, AppError> {
    git::retry_while_index_locked(|| Ok(run(make_args()?, None, timeout)?), || std::thread::sleep(git::LOCK_RETRY_WAIT))
}

/// `wsl.exe` を動かして出力を待つ。`timeout` を過ぎたら止めてエラーにする
pub fn run(args: Vec<String>, stdin: Option<&'static str>, timeout: Duration) -> Result<Output, String> {
    let mut cmd = Command::new(meguri_core::wsl::PROGRAM);
    cmd.args(&args)
        .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("wsl.exe を起動できません: {e}"))?;

    if let (Some(text), Some(mut pipe)) = (stdin, child.stdin.take()) {
        std::thread::spawn(move || {
            let _ = pipe.write_all(text.as_bytes());
        });
    }
    let stdout = read_in_background(child.stdout.take());
    let stderr = read_in_background(child.stderr.take());

    let started = Instant::now();
    // 終わるのを短い間隔から見に行き、だんだん間隔を延ばす（すぐ終わるコマンドを待たせない）
    let mut interval = Duration::from_millis(1);
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => break status,
            None if started.elapsed() > timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{} 秒たっても終わらないので止めました", timeout.as_secs()));
            }
            None => {
                std::thread::sleep(interval);
                interval = (interval * 2).min(Duration::from_millis(20));
            }
        }
    };
    Ok(Output { status, stdout: stdout.join().unwrap_or_default(), stderr: stderr.join().unwrap_or_default() })
}

fn read_in_background<R: Read + Send + 'static>(pipe: Option<R>) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut p) = pipe {
            let _ = p.read_to_end(&mut buf);
        }
        buf
    })
}

/// リリースビルドはコンソールを持たないので、wsl.exe のためにコンソールウィンドウが開かないようにする
pub fn hide_console(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}
