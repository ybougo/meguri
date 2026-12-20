//! PTY を使わない `wsl.exe` の実行（git の問い合わせ・fetch など）。

use crate::system::log;
use meguri_core::error::AppError;
use meguri_core::git;
use std::borrow::Cow;
use std::io::{Read, Write};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

/// 手元で終わる問い合わせ（状態・一覧・HEAD の中身など）を待つ時間
pub const QUERY_TIMEOUT: Duration = Duration::from_secs(30);
/// remote と通信する操作（fetch・pull など）を待つ時間
pub const NETWORK_TIMEOUT: Duration = Duration::from_secs(120);
/// 出力を読む量の上限（壊れたリポジトリや想定外の出力で、メモリを使い切らないように）。ファイルの一覧は大きなリポジトリでも
/// 読めるよう大きめにする。ファイルの中身は、それぞれのスクリプトで先に大きさを調べる
const MAX_STDOUT: u64 = 128 * 1024 * 1024;
/// 標準エラーは初めのこれだけを取っておき、残りは読み捨てる。git はファイルごとに警告（CRLF の変換など）を出すことがあり、
/// 量はこちらで決められないので、長いことだけでは失敗にしない
const MAX_STDERR: u64 = 256 * 1024;

pub async fn run_async(args: Vec<String>, stdin: Option<&'static str>, timeout: Duration) -> Result<Output, AppError> {
    crate::system::blocking::blocking(move || Ok(run(args, stdin, timeout)?)).await
}

/// stderr は画面にだけ返す。remote や外部コマンドの文には認証情報やファイルの内容が含まれることがある
pub fn failure(app: &tauri::AppHandle, what: &str, output: &Output) -> String {
    log::write(app, &format!("{what}: 失敗（{}）", output.status));
    String::from_utf8_lossy(&output.stderr).trim().to_owned()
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
    stdin: Option<&'static str>,
    timeout: Duration,
) -> Result<Output, AppError> {
    git::retry_while_index_locked(
        || Ok(run(make_args()?, stdin, timeout)?),
        || std::thread::sleep(git::LOCK_RETRY_WAIT),
    )
}

/// `wsl.exe` を動かして出力を待つ。`timeout` を過ぎたら止めてエラーにする
pub fn run(args: Vec<String>, stdin: Option<&'static str>, timeout: Duration) -> Result<Output, String> {
    run_input(args, stdin.map(|s| Cow::Borrowed(s.as_bytes())), timeout)
}

/// [`run`] と同じ。標準入力にバイト列（画像など）を渡せる
pub fn run_input(args: Vec<String>, stdin: Option<Cow<'static, [u8]>>, timeout: Duration) -> Result<Output, String> {
    let mut cmd = Command::new(meguri_core::wsl::PROGRAM);
    cmd.args(&args)
        .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("wsl.exe を起動できません: {e}"))?;

    if let (Some(input), Some(mut pipe)) = (stdin, child.stdin.take()) {
        std::thread::spawn(move || {
            let _ = pipe.write_all(&input);
        });
    }
    let stdout = read_in_background(child.stdout.take(), MAX_STDOUT, Overflow::Fail);
    let stderr = read_in_background(child.stderr.take(), MAX_STDERR, Overflow::Discard);

    let started = Instant::now();
    // 終わるのを短い間隔から見に行き、だんだん間隔を延ばす（すぐ終わるコマンドを待たせない）
    let mut interval = Duration::from_millis(1);
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())?
            && stdout.is_finished()
            && stderr.is_finished()
        {
            break status;
        }
        if started.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("{} 秒たっても終わらないので止めました", timeout.as_secs()));
        }
        std::thread::sleep(interval);
        interval = (interval * 2).min(Duration::from_millis(20));
    };
    let collect = |reader: std::thread::JoinHandle<Result<Vec<u8>, String>>| {
        reader.join().map_err(|_| "コマンドの出力を読み取れません".to_owned())?
    };
    Ok(Output { status, stdout: collect(stdout)?, stderr: collect(stderr)? })
}

/// 出力が上限を超えたときの扱い
#[derive(Clone, Copy)]
enum Overflow {
    /// エラーにする（読むのをやめてパイプを閉じるので、コマンドは書き込めずに終わる）
    Fail,
    /// 上限までを返し、残りはコマンドが終わるまで読み捨てる（コマンドが書き込みで止まらないように）
    Discard,
}

fn read_in_background<R: Read + Send + 'static>(
    pipe: Option<R>,
    limit: u64,
    overflow: Overflow,
) -> std::thread::JoinHandle<Result<Vec<u8>, String>> {
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let Some(mut pipe) = pipe else { return Ok(buf) };
        let read_error = |e: std::io::Error| format!("コマンドの出力を読み取れません: {e}");
        (&mut pipe).take(limit + 1).read_to_end(&mut buf).map_err(read_error)?;
        if buf.len() as u64 > limit {
            match overflow {
                Overflow::Fail => return Err("コマンドの出力が上限を超えました".into()),
                Overflow::Discard => {
                    buf.truncate(limit as usize);
                    std::io::copy(&mut pipe, &mut std::io::sink()).map_err(read_error)?;
                }
            }
        }
        Ok(buf)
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
