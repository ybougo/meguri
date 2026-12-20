import { Channel } from "@tauri-apps/api/core";
import { call } from "./invoke";
import type { PtyEvent, PtyOpenRequest } from "./commands";

export type { PtyOpenRequest } from "./commands";

export interface PtyHandle {
  readonly id: number;
  /** シェルを動かしているディストリビューション。分からなければ null */
  readonly distro: string | null;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

/** WSL 側で見つかった標準プリセットのコマンド（claude・codex・copilot・opencode・agy）。CLI 自体は起動しない */
export function findPresetCommands(distro: string | null, cwd: string): Promise<string[]> {
  return call("pty_preset_commands", { distro, cwd });
}

/** 残っているシェルをすべて止める（画面を読み込み直したとき、前の画面が開いたシェルが残らないように） */
export function killAllPtys(): Promise<void> {
  return call("pty_kill_all");
}

/**
 * WSL のシェルを PTY で開く。
 * 出力は生のバイト列で届く（UTF-8 の解釈は xterm.js に任せる）。onExit は出力をすべて届けてから呼ばれる
 * （出力と終了は同じ Channel で届くので、順が入れ替わらない）
 */
export async function openPty(
  req: PtyOpenRequest,
  onOutput: (data: Uint8Array) => void,
  onExit: (code: number | null) => void,
): Promise<PtyHandle> {
  const events = new Channel<PtyEvent>();
  events.onmessage = (event) => {
    if (event instanceof ArrayBuffer) onOutput(new Uint8Array(event));
    else onExit(event.code);
  };

  const { id, distro } = await call("pty_open", { req, onEvent: events });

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
        await call("pty_write", { id, data });
      }
    } catch {
      pending = ""; // 終了済みのターミナルへの入力は捨てる
    } finally {
      sending = false;
    }
  };

  return {
    id,
    distro,
    write(data) {
      pending += data;
      void flush();
    },
    resize(cols, rows) {
      call("pty_resize", { id, cols, rows }).catch(() => {});
    },
    kill() {
      call("pty_kill", { id }).catch(() => {});
    },
  };
}
