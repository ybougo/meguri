//! ターミナル（PTY）の管理。
//!
//! Windows では ConPTY の中で `wsl.exe` を起動する。出力は Channel で生のバイト列のまま画面へ送り、
//! UTF-8 の解釈は xterm.js に任せる。ターミナルの内容はログに書かない。

use crate::system::{log, winenv, wslcmd};
use meguri_core::error::AppError;
use meguri_core::wsl::PtyOpened;
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State};

struct Session {
    master: Box<dyn MasterPty + Send>,
    /// 入力はセッションごとのロックで書く。中のプログラムが入力を読まずに書き込みが詰まっても、
    /// ほかのターミナルの入力・大きさの変更・終了の処理を止めないよう、一覧のロックは書く前に外す
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

#[derive(Default)]
pub struct Ptys {
    next_id: AtomicU32,
    sessions: Mutex<HashMap<u32, Session>>,
}

impl Ptys {
    /// アプリの終了時に、残っているシェルをすべて止める
    pub fn kill_all(&self) {
        let mut sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        for (_, mut s) in sessions.drain() {
            let _ = s.killer.kill();
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenRequest {
    /// WSL のディストリビューション。None なら既定
    distro: Option<String>,
    /// WSL 側の作業ディレクトリ（`~` か絶対パス）
    cwd: String,
    cols: u16,
    rows: u16,
    /// プロンプトを出す前にシェルが実行するコマンド（起動プリセット・エージェントへの依頼）
    startup_command: Option<String>,
}

/// 出力と同じ Channel で最後に送る、シェルの終了の知らせ（出力は生のバイト列、終了はこの JSON で送る。
/// Channel をまたぐと届く順が決まらないので、同じ Channel にして最後の出力より先に届かないようにする）
#[derive(Clone, Serialize)]
pub struct ExitInfo {
    /// 終了コード。取れなかったときは None
    code: Option<u32>,
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { rows: rows.max(2), cols: cols.max(2), pixel_width: 0, pixel_height: 0 }
}

/// WSL 側で見つかった標準プリセットのコマンドを返す。CLI 自体は起動しない
#[tauri::command]
pub async fn pty_preset_commands(distro: Option<String>, cwd: String) -> Result<Vec<String>, AppError> {
    let args = meguri_core::wsl::preset_probe_args(distro.as_deref(), &cwd)?;
    let output = wslcmd::run_async(args, None, wslcmd::QUERY_TIMEOUT).await?;
    let error = || AppError::other("起動プリセットを確認できません");
    if !output.status.success() {
        return Err(error());
    }
    meguri_core::wsl::parse_preset_probe(&String::from_utf8_lossy(&output.stdout)).ok_or_else(error)
}

/// シェルを開き、ターミナルの ID と動かしているディストリビューションを返す。
///
/// 出力は生のバイト列で `on_event` に届く。終了は、出力をすべて送り終えてから同じ `on_event` に [`ExitInfo`] で届く。
#[tauri::command(async)]
pub fn pty_open(
    app: AppHandle,
    ptys: State<'_, Ptys>,
    req: OpenRequest,
    on_event: Channel<InvokeResponseBody>,
) -> Result<PtyOpened, AppError> {
    let build = |distro: Option<&str>| match req.startup_command.as_deref() {
        Some(command) => meguri_core::wsl::startup_shell_args(distro, &req.cwd, command),
        None => meguri_core::wsl::shell_args(distro, &req.cwd),
    };
    // 既定のものは、名前が分かってディストリビューション名として使える形のときだけ固定する
    let pinned = req.distro.clone().or_else(winenv::default_distro);
    let (distro, args) = match build(pinned.as_deref()) {
        Ok(args) => (pinned, args),
        Err(_) if req.distro.is_none() => (None, build(None)?),
        Err(e) => return Err(e.into()),
    };
    let pair = native_pty_system().openpty(size(req.cols, req.rows)).map_err(|e| format!("PTY を作れません: {e}"))?;

    let mut cmd = CommandBuilder::new(meguri_core::wsl::PROGRAM);
    cmd.args(&args);
    // wsl.exe 自身の作業ディレクトリ。WSL 側の場所は --cd で決まる
    if let Ok(home) = app.path().home_dir() {
        cmd.cwd(home);
    }
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| format!("wsl.exe を起動できません: {e}"))?;
    // 子プロセスが終わったときに読み取り側が EOF を受け取れるよう、こちらの slave は閉じておく
    drop(pair.slave);

    // ここから先で失敗したら、起動した wsl.exe を止めてからエラーにする（止める手段を誰も持たずに残らないように）
    let (mut reader, writer) = match (pair.master.try_clone_reader(), pair.master.take_writer()) {
        (Ok(reader), Ok(writer)) => (reader, writer),
        (Err(e), _) | (_, Err(e)) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(AppError::other(format!("PTY を使えません: {e}")));
        }
    };
    let killer = child.clone_killer();

    let id = ptys.next_id.fetch_add(1, Ordering::Relaxed) + 1;
    ptys.sessions
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id, Session { master: pair.master, writer: Arc::new(Mutex::new(writer)), killer });
    // 起動コマンドはログに書かない（依頼文にファイルの中身が入ることがある）
    log::write(&app, &format!("pty {id}: 起動 (distro {distro:?}, cwd {:?})", req.cwd));

    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    let reader_thread = std::thread::spawn(move || {
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if tx.send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
            }
        }
    });
    let on_output = on_event.clone();
    let sender_thread = std::thread::spawn(move || send_output(&rx, &on_output));

    std::thread::spawn(move || {
        let code = child.wait().ok().map(|s| s.exit_code());
        // ConPTY は疑似コンソールを閉じるまで出力のパイプが閉じないので、ここで master を捨てる。
        // 閉じるときに残りの出力が流れるので、読み終わるのを待ってから終了を知らせる。
        if let Some(ptys) = app.try_state::<Ptys>() {
            ptys.sessions.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
        }
        let _ = reader_thread.join();
        let _ = sender_thread.join();
        log::write(&app, &format!("pty {id}: 終了 (code {code:?})"));
        if let Ok(json) = serde_json::to_string(&ExitInfo { code }) {
            let _ = on_event.send(InvokeResponseBody::Json(json));
        }
    });

    Ok(PtyOpened { id, distro })
}

/// 画面へ送る間隔の最小値。送るたびに WebView で JavaScript を動かすので、大量の出力は細切れにせずまとめる
const SEND_INTERVAL: Duration = Duration::from_millis(8);
/// 1 回に送る量の上限。これを超えたら間隔を待たずに送る
const SEND_MAX: usize = 1024 * 1024;

/// 読んだ出力を画面へ送る。前に送ってから [`SEND_INTERVAL`] たっていればすぐ送り（キー入力のエコーを遅らせない）、
/// たっていなければそれまで待って、その間に届いた分とまとめて送る
fn send_output(rx: &mpsc::Receiver<Vec<u8>>, on_output: &Channel<InvokeResponseBody>) {
    let mut last = Instant::now().checked_sub(SEND_INTERVAL).unwrap_or_else(Instant::now);
    while let Ok(mut buf) = rx.recv() {
        let due = last + SEND_INTERVAL;
        let mut ended = false;
        while buf.len() < SEND_MAX {
            match rx.recv_timeout(due.saturating_duration_since(Instant::now())) {
                Ok(more) => buf.extend_from_slice(&more),
                Err(mpsc::RecvTimeoutError::Timeout) => break,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    ended = true;
                    break;
                }
            }
        }
        last = Instant::now();
        if on_output.send(InvokeResponseBody::Raw(buf)).is_err() || ended {
            break;
        }
    }
}

fn with_session<T>(ptys: &Ptys, id: u32, f: impl FnOnce(&mut Session) -> std::io::Result<T>) -> Result<T, AppError> {
    let mut sessions = ptys.sessions.lock().unwrap_or_else(|e| e.into_inner());
    let session =
        sessions.get_mut(&id).ok_or_else(|| AppError::not_found(format!("ターミナル {id} はもう終了しています")))?;
    f(session).map_err(|e| AppError::other(e.to_string()))
}

#[tauri::command(async)]
pub fn pty_write(ptys: State<'_, Ptys>, id: u32, data: String) -> Result<(), AppError> {
    let writer = with_session(&ptys, id, |s| Ok(Arc::clone(&s.writer)))?;
    let mut writer = writer.lock().unwrap_or_else(|e| e.into_inner());
    writer.write_all(data.as_bytes()).and_then(|()| writer.flush()).map_err(|e| AppError::other(e.to_string()))
}

#[tauri::command(async)]
pub fn pty_resize(ptys: State<'_, Ptys>, id: u32, cols: u16, rows: u16) -> Result<(), AppError> {
    with_session(&ptys, id, |s| s.master.resize(size(cols, rows)).map_err(std::io::Error::other))
}

#[tauri::command(async)]
pub fn pty_kill(ptys: State<'_, Ptys>, id: u32) -> Result<(), AppError> {
    with_session(&ptys, id, |s| s.killer.kill())
}

/// 残っているシェルをすべて止める。画面を読み込み直したとき、前の画面が開いたシェルが残らないように呼ぶ
#[tauri::command(async)]
pub fn pty_kill_all(ptys: State<'_, Ptys>) {
    ptys.kill_all();
}
