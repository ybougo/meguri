/**
 * 閉じる操作のうち、確認が要るもの（保存していない変更のあるファイル・動いているターミナル）。
 * 確認してから Repos の閉じる操作を呼ぶ。画面のどこから閉じても同じ確認を出すよう、ここにまとめる
 */

import { tr } from "$lib/i18n/i18n.svelte";
import { askConfirm } from "$lib/state/confirm.svelte";
import { baseName, type DocTab, type Pane, type Repo, type Repos, type TermTab } from "$lib/state/repos.svelte";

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
export async function closeTerminals(repos: Closer, terms: TermTab[]) {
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
