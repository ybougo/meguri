import { tr } from "$lib/i18n/i18n.svelte";
import type { AgentState, AgentStatus } from "$lib/domain/agentStatus";

/** ターミナルの一覧（Ctrl+Shift+L）の 1 行に使う値 */
export interface TerminalEntry {
  /** 絞り込みに使う文字（ワークスペース・リポジトリ・ブランチ・タブの名前） */
  text: string;
  status: AgentStatus | null;
  /** 最後に出力があった時刻（ms）。まだなければ null */
  lastOutput: number | null;
  exited: boolean;
}

/** 先に出す状態の順（急ぎのもの。指示待ちと知らせのないものは同じ扱い） */
const ORDER: AgentState[] = ["blocked", "error", "done", "working"];

function rank(e: TerminalEntry): number {
  if (e.exited) return ORDER.length + 1;
  const i = e.status ? ORDER.indexOf(e.status.state) : -1;
  return i < 0 ? ORDER.length : i;
}

/**
 * 打った語で絞り込み、急ぎの状態（承認待ち・エラー・完了・作業中）を先に、同じ状態の中は最後に出力があった新しい順に
 * 並べる。語は空白で区切り、どれも含むもの（大文字と小文字は区別しない）だけを残す。終わったターミナルは末尾に回す
 */
export function rankTerminals<T extends TerminalEntry>(entries: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matched = entries.filter((e) => {
    const text = e.text.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  // sort は安定なので、同じ順位で出力のないものは元の並び（ワークスペース・リポジトリ・worktree・タブの順）のまま
  return matched.sort((a, b) => rank(a) - rank(b) || (b.lastOutput ?? 0) - (a.lastOutput ?? 0));
}

/**
 * 並べたものを、プロジェクト（ワークスペースのリポジトリ）ごとにまとめる。まとまりは、いちばん急ぎ（並べた順でいちばん
 * 前）のターミナルがあるものから並べ、まとまりの中は並べた順のまま（どのプロジェクトで何が待っているかを見やすく
 * するため）。key はまとめる単位、title はまとまりの見出し
 */
export function groupTerminals<T>(
  ranked: readonly T[],
  keyOf: (entry: T) => string,
  titleOf: (entry: T) => string,
): { key: string; title: string; entries: T[] }[] {
  const groups = new Map<string, { key: string; title: string; entries: T[] }>();
  for (const e of ranked) {
    const key = keyOf(e);
    let g = groups.get(key);
    if (!g) {
      g = { key, title: titleOf(e), entries: [] };
      groups.set(key, g);
    }
    g.entries.push(e);
  }
  return [...groups.values()];
}

/**
 * 並びが変わった後に選んでおくもの。選んでいたものが残っていればそのまま（行の番号ではなく ID で覚える。並びが
 * 入れ替わったときに、Enter で見ていたのと別のものに移らないように）、なければ先頭
 */
export function keepSelection(ids: readonly number[], selected: number | null): number | null {
  return selected !== null && ids.includes(selected) ? selected : (ids[0] ?? null);
}

/** 最後に出力があってからの時間（「たった今」「3分前」など）。まだなければ「出力なし」 */
export function outputAge(lastOutput: number | null, now: number): string {
  if (lastOutput === null) return tr("出力なし");
  const sec = Math.max(0, Math.floor((now - lastOutput) / 1000));
  if (sec < 60) return tr("{0}秒前", sec);
  if (sec < 3600) return tr("{0}分前", Math.floor(sec / 60));
  if (sec < 86_400) return tr("{0}時間前", Math.floor(sec / 3600));
  return tr("{0}日前", Math.floor(sec / 86_400));
}
