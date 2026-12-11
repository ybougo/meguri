//! ターミナル（PTY）の管理。
//!
//! Windows では ConPTY の中で `wsl.exe` を起動する。出力は Channel で生のバイト列のまま画面へ送り、
//! UTF-8 の解釈は xterm.js に任せる。ターミナルの内容はログに書かない。

use crate::log;
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State};

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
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
pub struct OpenRequest {
    /// WSL のディストリビューション。None なら既定
    distro: Option<String>,
    /// WSL 側の作業ディレクトリ（`~` か絶対パス）
    cwd: String,
    cols: u16,
    rows: u16,
}

#[derive(Clone, Serialize)]
pub struct ExitInfo {
    /// 終了コード。取れなかったときは None
    code: Option<u32>,
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { rows: rows.max(2), cols: cols.max(2), pixel_width: 0, pixel_height: 0 }
}

/// シェルを開き、ターミナルの ID を返す。
///
/// 出力は `on_output` に、終了は `on_exit` に届く。`on_exit` は出力をすべて送り終えてから呼ぶ。
#[tauri::command]
pub fn pty_open(
    app: AppHandle,
    ptys: State<'_, Ptys>,
    req: OpenRequest,
    on_output: Channel<InvokeResponseBody>,
    on_exit: Channel<ExitInfo>,
) -> Result<u32, String> {
    let args = meguri_core::wsl::shell_args(req.distro.as_deref(), &req.cwd).map_err(|e| e.to_string())?;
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

    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let killer = child.clone_killer();

    let id = ptys.next_id.fetch_add(1, Ordering::Relaxed) + 1;
    ptys.sessions.lock().map_err(|e| e.to_string())?.insert(id, Session { master: pair.master, writer, killer });
    log::write(&app, &format!("pty {id}: 起動 ({} {})", meguri_core::wsl::PROGRAM, args.join(" ")));

    let reader_thread = std::thread::spawn(move || {
        let mut buf = vec![0u8; 16 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if on_output.send(InvokeResponseBody::Raw(buf[..n].to_vec())).is_err() {
                        break;
                    }
                }
            }
        }
    });

    std::thread::spawn(move || {
        let code = child.wait().ok().map(|s| s.exit_code());
        // ConPTY は疑似コンソールを閉じるまで出力のパイプが閉じないので、ここで master を捨てる。
        // 閉じるときに残りの出力が流れるので、読み終わるのを待ってから終了を知らせる。
        if let Some(ptys) = app.try_state::<Ptys>() {
            ptys.sessions.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
        }
        let _ = reader_thread.join();
        log::write(&app, &format!("pty {id}: 終了 (code {code:?})"));
        let _ = on_exit.send(ExitInfo { code });
    });

    Ok(id)
}

fn with_session<T>(ptys: &Ptys, id: u32, f: impl FnOnce(&mut Session) -> std::io::Result<T>) -> Result<T, String> {
    let mut sessions = ptys.sessions.lock().map_err(|e| e.to_string())?;
    let session = sessions.get_mut(&id).ok_or_else(|| format!("ターミナル {id} はもう終了しています"))?;
    f(session).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_write(ptys: State<'_, Ptys>, id: u32, data: String) -> Result<(), String> {
    with_session(&ptys, id, |s| {
        s.writer.write_all(data.as_bytes())?;
        s.writer.flush()
    })
}

#[tauri::command]
pub fn pty_resize(ptys: State<'_, Ptys>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    with_session(&ptys, id, |s| s.master.resize(size(cols, rows)).map_err(std::io::Error::other))
}

#[tauri::command]
pub fn pty_kill(ptys: State<'_, Ptys>, id: u32) -> Result<(), String> {
    with_session(&ptys, id, |s| s.killer.kill())
}

/// 残っているシェルをすべて止める。画面を読み込み直したとき、前の画面が開いたシェルが残らないように呼ぶ
#[tauri::command]
pub fn pty_kill_all(ptys: State<'_, Ptys>) {
    ptys.kill_all();
}
