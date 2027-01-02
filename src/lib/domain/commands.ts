/** コマンドの一覧（Ctrl+Shift+P）の 1 行 */
export interface PaletteCommand {
  /** 一覧の中で 1 つに決まる名前（選んでいる行を、並びが変わっても持ち続けるため） */
  id: string;
  /** まとまりの名前（「worktree: main」など）。行の前に薄く出し、絞り込みにも使う */
  group: string;
  label: string;
  /** 右に出すショートカット */
  keys?: string;
  /** 右に小さく出す補足（git のコマンドなど）。絞り込みにも使う */
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  run: () => void;
}

/**
 * 打った語で絞り込む。語は空白で区切り、どれもまとまり・名前・補足・ショートカットのどこかに含むもの（大文字と小文字は
 * 区別しない）だけを残す。並びは元のまま（まとまりごとに並べてあるので、近い操作が離れないように）
 */
export function filterCommands<T extends PaletteCommand>(commands: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...commands];
  return commands.filter((c) => {
    const text = `${c.group} ${c.label} ${c.hint ?? ""} ${c.keys ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}
