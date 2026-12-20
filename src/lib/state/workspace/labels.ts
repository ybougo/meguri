import { tr } from "$lib/i18n/i18n.svelte";
import { mostUrgent, type AgentStatus } from "$lib/domain/agentStatus";
import type { Worktree } from "$lib/ipc/git";
import { keepOrder } from "$lib/domain/order";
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

/** worktree の一覧の項目。並びを止めている間（`Repo.worktreeOrder`）は、止めたときの並びに増えたものを後ろに足す */
export function worktreeItems(repo: Repo): WorktreeItem[] {
  const items = currentWorktreeItems(repo);
  return repo.worktreeOrder ? keepOrder(items, repo.worktreeOrder, (it) => it.path) : items;
}

function currentWorktreeItems(repo: Repo): WorktreeItem[] {
  const s = repo.status;
  const items: WorktreeItem[] =
    s?.kind === "repo"
      ? byRecentCommit(s.worktrees.filter((w) => !w.bare)).map((w) => ({ path: w.path, wt: w, missing: false }))
      : [{ path: repo.path, wt: null, missing: false }];
  for (const g of repo.groups) {
    if (g.terms.length > 0 && !items.some((i) => i.path === g.path)) {
      items.push({ path: g.path, wt: null, missing: true });
    }
  }
  return items;
}

/**
 * worktree の並び。メインの作業ツリーを先頭に、ほかはブランチの一覧と同じく新しいコミットの順（同じ時刻とコミットのない
 * ものは git の順＝パスの順）
 */
function byRecentCommit(worktrees: Worktree[]): Worktree[] {
  const time = (w: Worktree) => w.commit?.time ?? Number.MIN_SAFE_INTEGER;
  const main = worktrees.filter((w) => w.is_main);
  const rest = worktrees.filter((w) => !w.is_main);
  // sort は安定なので、同じ時刻なら元の順（パスの順）のまま
  return [...main, ...rest.sort((a, b) => time(b) - time(a))];
}

/**
 * 一覧の worktree の行に出す、git の操作の印。動いている間は「pull 中…」、終わってしばらくは結果（✓ / ✗）。
 * なければ null
 */
export function opMark(repo: Repo, path: string): { text: string; busy: boolean; failed: boolean } | null {
  if (repo.busy && repo.busyPath === path) return { text: tr("{0}中…", repo.busy), busy: true, failed: false };
  const last = repo.results.find((r) => r.path === path);
  if (!last) return null;
  return last.ok
    ? { text: `✓ ${last.label}`, busy: false, failed: false }
    : { text: tr("✗ {0}に失敗", last.label), busy: false, failed: true };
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

/** 自動 fetch を止めている理由（ステータスバーと fetch のボタンの説明に出す） */
export function autoFetchBlockedText(): string {
  return tr(
    "このリポジトリの git 設定（.git/config）に、通信のときに外部コマンドを動かす指定（core.sshCommand や credential.helper など）があるため、自動 fetch をしていません。↻ で手動の fetch はできます",
  );
}

/** 変更を調べるときにリポジトリの設定の filter を止めていることの説明（変更の一覧と件数に添える） */
export function filtersOffText(): string {
  return tr(
    "このリポジトリの git 設定（.git/config）にある filter は、アプリが裏で動かす git では止めています（git-lfs・git-crypt の決まった形のものは動かします）。filter を通すファイルは、中身が変わっていなくても変更ありと出ることがあり、変更の数も実際と違うことがあります。正確な状態はターミナルの git status で確かめてください",
  );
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
