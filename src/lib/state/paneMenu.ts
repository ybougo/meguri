import { tr } from "$lib/i18n/i18n.svelte";
import type { MenuItem } from "$lib/domain/menu";
import { closePane, closePanes, type Closer } from "$lib/state/closing";
import type { Pane, Repos } from "$lib/state/repos.svelte";

/** 区画のメニューに使う Repos のところ */
export type PaneMenuTarget = Closer &
  Pick<Repos, "panes" | "termsIn" | "maximized" | "toggleMaximize" | "equalizePanes">;

/** 終了したターミナルだけの区画（ファイル・差分のタブも、動いているターミナルもない） */
export function exitedOnlyPanes(repos: Pick<Repos, "panes" | "termsIn">): Pane[] {
  return repos.panes.filter((p) => {
    const terms = repos.termsIn(p);
    return p.docs.length === 0 && terms.length > 0 && terms.every((t) => t.exited);
  });
}

/**
 * 区画の見出しの何もない所の右クリックメニュー。閉じた区画の動いているターミナルは、区画の × と同じく裏で動き続ける
 */
export function paneMenuItems(repos: PaneMenuTarget, p: Pane): MenuItem[] {
  const others = repos.panes.filter((q) => q.id !== p.id);
  const exited = exitedOnlyPanes(repos);
  const multi = repos.panes.length > 1;
  return [
    {
      label: repos.maximized === p.id ? tr("最大化をやめる") : tr("最大化"),
      hint: "Ctrl+Shift+Z",
      disabled: !multi,
      action: () => repos.toggleMaximize(p.id),
    },
    {
      label: tr("区画の大きさをそろえる"),
      hint: "Ctrl+Shift+=",
      disabled: !multi,
      action: () => repos.equalizePanes(),
    },
    "separator",
    { label: tr("区画を閉じる"), disabled: !multi, action: () => void closePane(repos, p) },
    { label: tr("ほかの区画を閉じる"), disabled: others.length === 0, action: () => void closePanes(repos, others) },
    {
      label: tr("終了したターミナルだけの区画を閉じる"),
      hint: exited.length > 0 ? String(exited.length) : undefined,
      disabled: exited.length === 0 || !multi,
      action: () => void closePanes(repos, exited),
    },
  ];
}
