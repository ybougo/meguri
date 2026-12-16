import { tr } from "$lib/i18n/i18n.svelte";
import { mostUrgent, type AgentStatus } from "$lib/domain/agentStatus";
import type { Worktree } from "$lib/ipc/git";
import type { TermTab, Repo, WorktreeItem } from "./types";

export function baseName(path: string): string {
  if (path === "~" || path === "/") return path;
  return path.replace(/\/+$/, "").split("/").pop() || path;
}

export function termLabel(t: TermTab): string {
  return t.presetName ?? (t.title || tr("ターミナル {0}", t.sequence));
}

/** ブランチ名。detached なら短いハッシュ */
export function shortRef(w: Worktree | null | undefined): string | null {
  return w?.branch ?? w?.head?.slice(0, 7) ?? null;
}

export function worktreeLabel(repo: Repo, path: string): string {
  const worktree = repo.status?.kind === "repo" ? repo.status.worktrees.find((w) => w.path === path) : null;
  return shortRef(worktree) ?? baseName(path);
}

export function worktreeItems(repo: Repo): WorktreeItem[] {
  const s = repo.status;
  const items: WorktreeItem[] =
    s?.kind === "repo"
      ? s.worktrees.filter((w) => !w.bare).map((w) => ({ path: w.path, wt: w, missing: false }))
      : [{ path: repo.path, wt: null, missing: false }];
  for (const g of repo.groups) {
    if (g.terms.length > 0 && !items.some((i) => i.path === g.path)) {
      items.push({ path: g.path, wt: null, missing: true });
    }
  }
  return items;
}

/** 選んでいる worktree の git の情報 */
export function currentWorktree(repo: Repo): Worktree | null {
  const s = repo.status;
  return s?.kind === "repo" ? (s.worktrees.find((w) => w.path === repo.selected) ?? null) : null;
}

/** WSL に git がないときの知らせ（git の管理外のフォルダとは分けて出す）。git があれば null */
export function gitMissingText(repo: Repo, distro: string): string | null {
  return repo.status?.kind === "git_missing" ? tr("{0} に git が見つかりません", distro || "WSL") : null;
}

/** エラーの理由の 1 行（git の `fatal:` / `error:` の行、なければ最初の行） */
export function errorLine(e: unknown): string {
  const lines = String(e).split("\n");
  return (lines.find((l) => /^(fatal|error):/.test(l.trim())) ?? lines[0]).trim();
}

/** ターミナルの並びの印（いちばん急ぎの状態と、見ていない出力があるか） */
export function termsMark(terms: TermTab[]): { status: AgentStatus | null; unread: boolean } {
  return { status: mostUrgent(terms.map((t) => t.status)), unread: terms.some((t) => t.unread) };
}
