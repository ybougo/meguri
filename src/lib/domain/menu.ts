/** 右クリックメニューの項目。"separator" は区切り線 */
export type MenuItem =
  | {
      label: string;
      action: () => void;
      /** 右に小さく出す補足（git のコマンドなど） */
      hint?: string;
      danger?: boolean;
      disabled?: boolean;
    }
  | "separator";

export interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

/** 右クリック、またはキーボード（メニューキー・Shift+F10）で開いたときの位置 */
export function menuPosition(e: MouseEvent | KeyboardEvent): { x: number; y: number } {
  if (e instanceof MouseEvent && e.type === "contextmenu" && (e.clientX || e.clientY)) {
    return { x: e.clientX, y: e.clientY };
  }
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return { x: r.left + 16, y: r.top + r.height / 2 };
}

export function isMenuKey(e: KeyboardEvent): boolean {
  return e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey);
}

/** 一覧の項目のキー操作: Enter・Space は action（切り替えなど）、メニューキー・Shift+F10 は openMenu */
export function onItemKey(e: KeyboardEvent, action: (() => void) | null, openMenu: () => void) {
  if (isMenuKey(e)) {
    openMenu();
  } else if (action && (e.key === "Enter" || e.key === " ")) {
    e.preventDefault();
    action();
  }
}
