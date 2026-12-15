import { Channel, invoke } from "@tauri-apps/api/core";

export interface OpenRequest {
  /** WSL のディストリビューション。null なら既定 */
  distro: string | null;
  /** WSL 側の作業ディレクトリ（`~` か絶対パス） */
  cwd: string;
  cols: number;
  rows: number;
  /** プロンプトを出す前にシェルが実行するコマンド（起動プリセット・エージェントへの依頼） */
  startupCommand?: string | null;
}

export interface PtyHandle {
  readonly id: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

function findPresetCommands(distro: string | null, cwd: string): Promise<string[]> {
  return invoke<string[]>("pty_preset_commands", { distro, cwd });
}

/** 起動メニュー用の確認結果を、ディストリビューションと作業ディレクトリごとに使い回す */
export class PresetCommandCache {
  private results = new Map<string, { commands: string[] | null; at: number }>();
  private pending = new Map<string, Promise<string[] | null>>();

  private key(distro: string | null, cwd: string): string {
    return JSON.stringify([distro, cwd]);
  }

  known(distro: string | null, cwd: string): string[] | null | undefined {
    return this.results.get(this.key(distro, cwd))?.commands;
  }

  check(distro: string | null, cwd: string): Promise<string[] | null> {
    const key = this.key(distro, cwd);
    const pending = this.pending.get(key);
    if (pending) return pending;
    const result = this.results.get(key);
    if (result?.commands && Date.now() - result.at < 30_000) return Promise.resolve(result.commands);

    const request = findPresetCommands(distro, cwd)
      .catch(() => null)
      .then((commands) => {
        this.results.set(key, { commands, at: Date.now() });
        this.pending.delete(key);
        return commands;
      });
    this.pending.set(key, request);
    return request;
  }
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
