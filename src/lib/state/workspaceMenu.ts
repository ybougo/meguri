import { tr } from "$lib/i18n/i18n.svelte";
import { statusLabel } from "$lib/domain/agentStatus";
import type { MenuItem } from "$lib/domain/menu";
import { askText } from "$lib/state/confirm.svelte";
import { closeWorkspace } from "$lib/state/closing";
import type { Workspaces } from "$lib/state/workspaces.svelte";

/** 今のワークスペースの名前を変える（空にすると、開いているリポジトリの名前から作るものに戻る） */
export async function renameWorkspace(workspaces: Workspaces) {
  const ws = workspaces.currentWorkspace;
  const name = await askText(
    tr("ワークスペースの名前（空にすると、開いているリポジトリの名前を出します）"),
    workspaces.displayName(ws),
    { ok: tr("保存") },
  );
  if (name !== null) workspaces.rename(ws.id, name);
}

/**
 * ワークスペースのメニュー（上段の切り替え・コマンドの一覧で使う）。一覧（今のものに印、裏のものには中のターミナルの
 * いちばん急ぎの状態か「新しい出力」を添える）と、新しく作る・名前を変える・閉じる
 */
export function workspaceMenuItems(workspaces: Workspaces): MenuItem[] {
  const current = workspaces.currentWorkspace;
  return [
    ...workspaces.items.map((w): MenuItem => {
      const mark = workspaces.mark(w);
      const status = mark.status && mark.status.state !== "idle" ? statusLabel(mark.status) : undefined;
      return {
        label: `${w.id === current.id ? "● " : ""}${workspaces.displayName(w)}`,
        hint: w.id === current.id ? tr("表示中") : (status ?? (mark.unread ? tr("新しい出力") : undefined)),
        action: () => void workspaces.switchTo(w.id),
      };
    }),
    "separator",
    { label: tr("新しいワークスペース"), action: () => workspaces.create() },
    { label: tr("名前を変える…"), action: () => void renameWorkspace(workspaces) },
    {
      label: tr("このワークスペースを閉じる…"),
      danger: true,
      disabled: workspaces.items.length < 2,
      action: () => void closeWorkspace(workspaces, current),
    },
  ];
}
