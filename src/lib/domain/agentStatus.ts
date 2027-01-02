import { tr } from "$lib/i18n/i18n.svelte";
/**
 * ターミナルの中で動くプログラム（エージェントの CLI など）が知らせる状態（OSC 7501 Program Status Protocol）。
 *
 * 報告は `ESC ] 7501 ; state=working:app=claude-code ST` の形で、`state` は idle・working・done・blocked・error・clear。
 * 問い合わせ `ESC ] 7501 ; ? ST` に同じ形で `?` を返すと、対応している端末とみなして報告を送ってくる CLI がある
 * （Claude Code。Codex は問い合わせなしで送る）。使うのは state・id・kind・app だけで、ほかのキーは無視する。
 * 送ってこない CLI では何も出さない（「新しい出力」の印だけになる）。
 */

export type AgentState = "idle" | "working" | "done" | "blocked" | "error";

export interface AgentStatus {
  state: AgentState;
  /** blocked のときに待っているもの（permission・question・auth）。分からなければ null */
  kind: string | null;
  /** 知らせてきたプログラムの名前（app。claude-code・codex など）。最後に名乗った名前で、名乗らなければ null */
  app: string | null;
  /** いちばん急ぎの記録のほかに、作業中のものがある */
  busy?: boolean;
}

/** 入力を受けるかを決める状態。印に出すものではなく、ほかに作業中の記録があれば作業中とする。知らせがなければ hook の状態 */
export function inputState(status: AgentStatus | null, hookState: "idle" | "working" | null): AgentState | null {
  if (!status) return hookState;
  return status.busy && (status.state === "done" || status.state === "idle") ? "working" : status.state;
}

/** 問い合わせへの答え。状態の知らせに対応している端末だと伝える */
export const STATUS_REPLY = "\x1b]7501;?\x1b\\";

/**
 * 文字をキーの入力の形（win32-input-mode の `ESC [ Vk ; Sc ; Uc ; Kd ; Cs ; Rc _`）にする。ConPTY は、入力に来た OSC を
 * 中のプログラムに渡さずに捨てるが、この形なら 1 文字ずつ渡す
 */
export function asKeyInput(text: string): string {
  return [...text].map((c) => `\x1b[0;0;${c.charCodeAt(0)};1;0;1_`).join("");
}

interface Report {
  state: AgentState | "clear";
  /** 空なら最上位の記録 */
  id: string;
  kind: string | null;
  app: string | null;
}

const STATES = new Set(["idle", "working", "done", "blocked", "error", "clear"]);

/** 目立たせる順（先頭ほど急ぎ） */
const PRIORITY: AgentState[] = ["blocked", "error", "done", "working", "idle"];

/** 報告の本体（`7501;` より後）を読む。state がない・知らない値なら null */
export function parseReport(data: string): Report | null {
  const pairs = new Map<string, string>();
  for (const part of data.split(":")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    pairs.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  const state = pairs.get("state");
  if (!state || !STATES.has(state)) return null;
  return {
    state: state as Report["state"],
    id: pairs.get("id") ?? "",
    kind: pairs.get("kind") || null,
    app: pairs.get("app") || null,
  };
}

/**
 * 1 つのターミナルで覚えておく記録の数の上限。id はプログラムが自由に付けられるので、消さずに送り続けられても
 * 増え続けないよう、超えたら古いものから捨てる
 */
const MAX_RECORDS = 64;

/** ターミナル 1 つ分の記録。1 つのプログラムが id で複数の記録（起動時の確認など）を持てる */
export class StatusRecords {
  private records = new Map<string, Omit<AgentStatus, "app">>();
  private app: string | null = null;

  apply(r: Report) {
    if (r.app) this.app = r.app;
    if (r.state !== "clear") {
      // 入れ直して新しい順の末尾に移す（上限を超えたときに、最近の記録を残す）
      this.records.delete(r.id);
      this.records.set(r.id, { state: r.state, kind: r.state === "blocked" ? r.kind : null });
      for (const id of this.records.keys()) {
        if (this.records.size <= MAX_RECORDS) break;
        this.records.delete(id);
      }
    } else if (r.id === "") {
      this.records.clear();
    } else {
      for (const id of [...this.records.keys()]) {
        if (id === r.id || id.startsWith(`${r.id}/`)) this.records.delete(id);
      }
    }
  }

  /** プロセスが終わった・シェルのプロンプトに戻ったら、作業中と入力待ちの記録は消す（done・error は残す） */
  dropTransient(): boolean {
    return this.removeWhere((s) => s.state === "working" || s.state === "blocked");
  }

  /** 見たので、終わった知らせ（done）は指示待ちにする（印は出ない。CLI が終わって何も知らせていないときとは分ける） */
  markSeen(): boolean {
    let changed = false;
    for (const [id, s] of this.records) {
      if (s.state !== "done") continue;
      this.records.set(id, { ...s, state: "idle" });
      changed = true;
    }
    return changed;
  }

  /** いちばん急ぎの状態 */
  summary(): AgentStatus | null {
    const best = mostUrgent(this.records.values());
    if (!best) return null;
    const busy = best.state !== "working" && [...this.records.values()].some((r) => r.state === "working");
    return { ...best, app: this.app, ...(busy ? { busy } : {}) };
  }

  private removeWhere(pred: (s: Omit<AgentStatus, "app">) => boolean): boolean {
    let changed = false;
    for (const [id, s] of this.records) {
      if (pred(s)) {
        this.records.delete(id);
        changed = true;
      }
    }
    return changed;
  }
}

export function mostUrgent<S extends Pick<AgentStatus, "state">>(list: Iterable<S | null>): S | null {
  let best: S | null = null;
  for (const s of list) {
    if (s && (!best || PRIORITY.indexOf(s.state) < PRIORITY.indexOf(best.state))) best = s;
  }
  return best;
}

/** 印に添える説明 */
export function statusLabel(s: AgentStatus): string {
  switch (s.state) {
    case "blocked":
      return s.kind === "permission"
        ? tr("承認待ち")
        : s.kind === "question"
          ? tr("質問への回答待ち")
          : s.kind === "auth"
            ? tr("サインイン待ち")
            : tr("入力待ち");
    case "error":
      return tr("エラーで停止");
    case "done":
      return tr("完了（未確認）");
    case "working":
      return tr("作業中");
    case "idle":
      return tr("指示待ち");
  }
}
