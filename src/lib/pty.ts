import { Channel, invoke } from "@tauri-apps/api/core";

export interface OpenRequest {
  /** WSL のディストリビューション。null なら既定 */
  distro: string | null;
  /** WSL 側の作業ディレクトリ（`~` か絶対パス） */
  cwd: string;
  cols: number;
  rows: number;
  /** プロンプトを出す前にシェルが実行するプリセット */
  startupCommand?: string | null;
}

export interface PtyHandle {
  readonly id: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

/**
 * WSL のシェルを PTY で開く。
 * 出力は生のバイト列で届く（UTF-8 の解釈は xterm.js に任せる）。onExit は出力を送り終えてから呼ばれる。
 */
export async function openPty(
  req: OpenRequest,
  onOutput: (data: Uint8Array) => void,
  onExit: (code: number | null) => void,
): Promise<PtyHandle> {
  const output = new Channel<ArrayBuffer>();
  output.onmessage = (buf) => onOutput(new Uint8Array(buf));
  const exit = new Channel<{ code: number | null }>();
  exit.onmessage = (e) => onExit(e.code);

  const id = await invoke<number>("pty_open", { req, onOutput: output, onExit: exit });

  // invoke は並行に走るので、入力の順序が入れ替わらないよう 1 本ずつ送る。送信中の入力はまとめて次に送る
  let pending = "";
  let sending = false;
  const flush = async () => {
    if (sending) return;
    sending = true;
    try {
      while (pending) {
        const data = pending;
        pending = "";
        await invoke("pty_write", { id, data });
      }
    } catch {
      pending = ""; // 終了済みのターミナルへの入力は捨てる
    } finally {
      sending = false;
    }
  };

  return {
    id,
    write(data) {
      pending += data;
      void flush();
    },
    resize(cols, rows) {
      invoke("pty_resize", { id, cols, rows }).catch(() => {});
    },
    kill() {
      invoke("pty_kill", { id }).catch(() => {});
    },
  };
}
