import { tr } from "$lib/i18n/i18n.svelte";
import type { MenuItem } from "$lib/domain/menu";
import { joinPath, relPath } from "$lib/domain/paths";
import { closeDoc, closeDocs, closeTerminal, closeTerminals, type Closer } from "$lib/state/closing";
import type { DocTab, Pane, Repos, TermTab } from "$lib/state/repos.svelte";

/** タブのメニューに使う Repos のところ */
export type TabMenuTarget = Closer & Pick<Repos, "termsIn" | "copy" | "reveal">;

/** 右クリックしたタブ */
export type PaneTab = { term: TermTab } | { doc: DocTab };

/**
 * 区画のタブの右クリックメニュー。まとめて閉じるのは、押したタブと同じ種類（ターミナル・ファイル）のタブだけ
 * （ファイルを片づけるつもりで、エージェントの動いているターミナルまで閉じないように）
 */
export function tabMenuItems(repos: TabMenuTarget, p: Pane, tab: PaneTab): MenuItem[] {
  if ("term" in tab) {
    const terms = repos.termsIn(p);
    const i = terms.indexOf(tab.term);
    const others = terms.filter((t) => t !== tab.term);
    const right = terms.slice(i + 1);
    return [
      { label: tr("閉じる"), action: () => void closeTerminal(repos, tab.term) },
      {
        label: tr("その他のターミナルを閉じる"),
        action: () => void closeTerminals(repos, others),
        disabled: !others.length,
      },
      {
        label: tr("右側のターミナルを閉じる"),
        action: () => void closeTerminals(repos, right),
        disabled: !right.length,
      },
      { label: tr("ターミナルをすべて閉じる"), action: () => void closeTerminals(repos, terms) },
      "separator",
      { label: tr("パスをコピー"), hint: "worktree", action: () => void repos.copy(p.path, tr("パス")) },
      { label: tr("エクスプローラーで開く"), hint: "worktree", action: () => repos.reveal(p.repoId, p.path, false) },
    ];
  }
  const d = tab.doc;
  const docs = p.docs;
  const i = docs.indexOf(d);
  const others = docs.filter((x) => x !== d);
  const right = docs.slice(i + 1);
  const abs = d.kind === "diff" ? joinPath(d.worktree, d.path) : d.path;
  const rel = d.kind === "diff" ? d.path : relPath(p.path, d.path);
  const close: MenuItem[] = [
    { label: tr("閉じる"), action: () => void closeDoc(repos, d) },
    { label: tr("その他のファイルを閉じる"), action: () => void closeDocs(repos, others), disabled: !others.length },
    { label: tr("右側のファイルを閉じる"), action: () => void closeDocs(repos, right), disabled: !right.length },
    { label: tr("ファイルをすべて閉じる"), action: () => void closeDocs(repos, [...docs]) },
  ];
  if (d.kind === "request") return close;
  return [
    ...close,
    "separator",
    { label: tr("パスをコピー"), action: () => void repos.copy(abs, tr("パス")) },
    { label: tr("相対パスをコピー"), action: () => void repos.copy(rel, tr("相対パス")) },
    {
      label: tr("エクスプローラーで表示"),
      action: () => repos.reveal(d.repoId, abs, true),
      disabled: d.kind === "diff" && d.status === "D",
    },
  ];
}
