/**
 * 閉じる操作のうち、確認が要るもの（保存していない変更のあるファイル・動いているターミナル）。
 * 確認してから Repos の閉じる操作を呼ぶ。画面のどこから閉じても同じ確認を出すよう、ここにまとめる
 */

import { tr } from "$lib/i18n/i18n.svelte";
import { askConfirm } from "$lib/state/confirm.svelte";
import { baseName, type DocTab, type Pane, type Repo, type Repos, type TermTab } from "$lib/state/repos.svelte";
import type { Workspace, Workspaces } from "$lib/state/workspaces.svelte";

/** 閉じる操作に使う Repos のところ */
export type Closer = Pick<
  Repos,
  "closeDoc" | "closeTerminal" | "closePane" | "closeRepo" | "dirtyDocs" | "docsClosedWith"
>;

function confirmClose(message: string): Promise<boolean> {
  return askConfirm(message, { ok: tr("閉じる"), danger: true });
}

/** ファイル・差分のタブを閉じる。保存していない変更があれば確認する */
export async function closeDoc(repos: Closer, d: DocTab) {
  if (d.dirty && !(await confirmClose(tr("「{0}」に保存していない変更があります。閉じますか？", baseName(d.path))))) {
    return;
  }
  repos.closeDoc(d.id);
}

/** ファイル・差分のタブをまとめて閉じる。保存していない変更のあるものがあれば確認する */
export async function closeDocs(repos: Closer, docs: DocTab[]) {
  const dirty = docs.filter((d) => d.dirty).length;
  if (
    dirty > 0 &&
    !(await confirmClose(tr("保存していない変更のあるファイルが {0} 個あります。閉じますか？", dirty)))
  ) {
    return;
  }
  for (const d of docs) repos.closeDoc(d.id);
}

/** ターミナルをまとめて閉じる。動いているものが 2 個以上なら確認する（中のエージェントも止まるため） */
export async function closeTerminals(repos: Pick<Closer, "closeTerminal">, terms: TermTab[]) {
  const running = terms.filter((t) => !t.exited).length;
  const message = tr("ターミナル {0} 個を閉じますか？中で動いているプログラムも止まります。", running);
  if (running > 1 && !(await confirmClose(message))) return;
  for (const t of terms) repos.closeTerminal(t.id);
}

/** 区画を閉じる。保存していない変更のあるファイルがあれば確認する */
export async function closePane(repos: Closer, p: Pane) {
  const dirty = repos.dirtyDocs(p.id).length;
  const message = tr("保存していない変更のあるファイルが {0} 個あります。区画を閉じますか？", dirty);
  if (dirty > 0 && !(await confirmClose(message))) return;
  repos.closePane(p.id);
}

/**
 * 区画をまとめて閉じる（中のターミナルは裏で動き続ける）。保存していない変更のあるファイルがあれば、まとめて 1 度確認する
 */
export async function closePanes(repos: Closer, panes: Pane[]) {
  const dirty = panes.reduce((n, p) => n + repos.dirtyDocs(p.id).length, 0);
  const message = tr("保存していない変更のあるファイルが {0} 個あります。区画を閉じますか？", dirty);
  if (dirty > 0 && !(await confirmClose(message))) return;
  for (const p of panes) repos.closePane(p.id);
}

/**
 * リポジトリを閉じる。動いているターミナルか、一緒に閉じるタブに保存していない変更のあるものがあれば確認する
 * （閉じる区画にあるほかのリポジトリのタブも一緒に閉じるので、それも数える）
 */
export async function closeRepo(repos: Closer, r: Repo) {
  const running = r.groups.flatMap((g) => g.terms).filter((t) => !t.exited).length;
  const terms = tr("「{0}」のターミナル {1} 個を閉じますか？", baseName(r.path), running);
  if (running > 0 && !(await confirmClose(terms))) return;
  const dirty = repos.docsClosedWith(r.id).filter((d) => d.dirty).length;
  const docs = tr("保存していない変更のあるファイルが {0} 個あります。閉じますか？", dirty);
  if (dirty > 0 && !(await confirmClose(docs))) return;
  repos.closeRepo(r.id);
}

/** ワークスペースを閉じるのに使う Workspaces のところ */
export type WorkspaceCloser = Pick<Workspaces, "remove" | "displayName">;

/**
 * ワークスペースを閉じる（一覧から消す）。動いているターミナルか、保存していない変更のあるファイルがあれば確認する。
 * 動いていなくても、名前を付けた組は消えると戻せないので確認する
 */
export async function closeWorkspace(workspaces: WorkspaceCloser, ws: Workspace) {
  const repos = ws.repos;
  const running = repos?.list.flatMap((r) => r.groups.flatMap((g) => g.terms)).filter((t) => !t.exited).length ?? 0;
  const dirty = repos?.panes.flatMap((p) => p.docs).filter((d) => d.dirty).length ?? 0;
  const name = workspaces.displayName(ws);
  const lines = [
    tr("ワークスペース「{0}」を閉じて、一覧から消しますか？", name),
    running > 0 ? tr("・動いているターミナル {0} 個も止まります", running) : "",
    dirty > 0 ? tr("・保存していない変更のあるファイルが {0} 個あります", dirty) : "",
  ].filter(Boolean);
  if (!(await confirmClose(lines.join("\n")))) return;
  workspaces.remove(ws.id);
}
