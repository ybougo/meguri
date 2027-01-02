//! PTY を使わない `wsl.exe` の実行（git の問い合わせ・fetch など）。

use crate::system::log;
use meguri_core::error::AppError;
use std::borrow::Cow;
use std::io::{Read, Write};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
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

/// 読み取りだけの問い合わせを、もう 1 つ起動するまでに待つ時間（初めの起動から）。`wsl.exe` は WSL との接続に失敗して、
/// 何十秒も返らないことがある（カーネルが接続用のメモリを確保できないときなど）。同じときに起動したほかのものは普通に返る
const QUERY_RETRIES: [Duration; 2] = [Duration::from_secs(3), Duration::from_secs(8)];

/// [`run_async`] と同じ。ただし返らなければもう 1 つ起動し、先に返事のあったほうを使う（[`QUERY_RETRIES`]）。
/// 何度動かしても同じ、読み取りだけの軽い問い合わせに使う。起動し直したら、`what` とかかった時間をログに書く
pub async fn query_async(
    app: &tauri::AppHandle,
    what: &'static str,
    args: Vec<String>,
    stdin: Option<&'static str>,
) -> Result<Output, AppError> {
    let app = app.clone();
    crate::system::blocking::blocking(move || {
        let began = Instant::now();
        let run = move |cancel: &AtomicBool| {
            let input = stdin.map(|s| Cow::Borrowed(s.as_bytes()));
            match execute(args.clone(), input, QUERY_TIMEOUT.saturating_sub(began.elapsed()), cancel)? {
                Ran::Finished(output) => Ok(output),
                Ran::TimedOut(_) => Err(timed_out(QUERY_TIMEOUT)),
            }
        };
        let (result, started) = meguri_core::hedge::hedge(&QUERY_RETRIES, run, answered);
        if started > 1 {
            let took = began.elapsed().as_millis();
            log::write(&app, &format!("{what}: wsl.exe が返らないので起動し直しました（{started} つ、{took} ms）"));
        }
        Ok(result?)
    })
    .await
}

/// WSL の中のコマンドが返事をしたか。0 でない終了コードも返事として使う（ファイルがなかったことを表すものなど）。
/// `wsl.exe` は自分が失敗すると -1 か 1 で終わるので、その 2 つは返事とみなさない
fn answered(output: &Output) -> bool {
    output.status.code().is_some_and(|code| code == 0 || (2..=255).contains(&code))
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

/// `wsl.exe` を動かして出力を待つ。`timeout` を過ぎたら止めてエラーにする
pub fn run(args: Vec<String>, stdin: Option<&'static str>, timeout: Duration) -> Result<Output, String> {
    run_input(args, stdin.map(|s| Cow::Borrowed(s.as_bytes())), timeout)
}

/// [`run`] と同じ。標準入力にバイト列（画像など）を渡せる
pub fn run_input(args: Vec<String>, stdin: Option<Cow<'static, [u8]>>, timeout: Duration) -> Result<Output, String> {
    match execute(args, stdin, timeout, &AtomicBool::new(false))? {
        Ran::Finished(output) => Ok(output),
        Ran::TimedOut(_) => Err(timed_out(timeout)),
    }
}

/// [`run_input`] と同じ。ただし `timeout` を過ぎたら、止めるまでの標準出力と、止めたことを書いた標準エラーを返す
/// （何件もまとめて処理するコマンドで、終わっている件の結果を捨てないように）
pub fn run_partial(args: Vec<String>, stdin: Cow<'static, [u8]>, timeout: Duration) -> Result<Output, String> {
    match execute(args, Some(stdin), timeout, &AtomicBool::new(false))? {
        Ran::Finished(output) => Ok(output),
        Ran::TimedOut(Some(output)) => Ok(Output { stderr: timed_out(timeout).into_bytes(), ..output }),
        Ran::TimedOut(None) => Err(timed_out(timeout)),
    }
}

fn timed_out(timeout: Duration) -> String {
    format!("{} 秒たっても終わらないので止めました", timeout.as_secs())
}

enum Ran {
    Finished(Output),
    /// 時間を過ぎたので止めた。止めるまでの出力（読み終えられなければ None）
    TimedOut(Option<Output>),
}

/// 止めた後に、残りの出力を読み終えるのを待つ時間
const DRAIN_TIMEOUT: Duration = Duration::from_secs(1);
/// `cancel` を見る間隔
const CANCEL_POLL: Duration = Duration::from_millis(100);

/// `timeout` を過ぎるか `cancel` が立ったら止める
fn execute(
    args: Vec<String>,
    stdin: Option<Cow<'static, [u8]>>,
    timeout: Duration,
    cancel: &AtomicBool,
) -> Result<Ran, String> {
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
    // 出力を読み終えたら知らせてもらう（終わるのを一定の間隔で見に行くと、その間隔の分だけ遅れるため）
    let (done, finished) = mpsc::channel::<()>();
    let stdout = read_in_background(child.stdout.take(), MAX_STDOUT, Overflow::Fail, done.clone());
    let stderr = read_in_background(child.stderr.take(), MAX_STDERR, Overflow::Discard, done);

    let deadline = Instant::now() + timeout;
    let collect = |reader: std::thread::JoinHandle<Result<Vec<u8>, String>>| {
        reader.join().map_err(|_| "コマンドの出力を読み取れません".to_owned())?
    };
    // 何も送らないので、両方が終わる（送り手がなくなる）まで待つことになる
    let read_all = |until: Instant| {
        let left = until.saturating_duration_since(Instant::now());
        finished.recv_timeout(left) == Err(mpsc::RecvTimeoutError::Disconnected)
    };
    let mut read = false;
    while !read && !cancel.load(Ordering::Relaxed) && Instant::now() < deadline {
        read = read_all(deadline.min(Instant::now() + CANCEL_POLL));
    }
    if !read {
        let _ = child.kill();
        let status = child.wait().map_err(|e| e.to_string())?;
        if !read_all(Instant::now() + DRAIN_TIMEOUT) {
            return Ok(Ran::TimedOut(None));
        }
        return Ok(Ran::TimedOut(Some(Output { status, stdout: collect(stdout)?, stderr: collect(stderr)? })));
    }
    // 出力が閉じた後は、すぐに終わる
    let mut interval = Duration::from_millis(1);
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            break child.wait().map_err(|e| e.to_string())?;
        }
        std::thread::sleep(interval);
        interval = (interval * 2).min(Duration::from_millis(20));
    };
    Ok(Ran::Finished(Output { status, stdout: collect(stdout)?, stderr: collect(stderr)? }))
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
    done: mpsc::Sender<()>,
) -> std::thread::JoinHandle<Result<Vec<u8>, String>> {
    std::thread::spawn(move || {
        // 終わるときに（失敗しても）捨てられ、待っている側に伝わる
        let _done = done;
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
