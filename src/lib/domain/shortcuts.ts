/** アプリのキー操作。ターミナルには渡さない */
export type Shortcut =
  | "newTerminal"
  | "closeTerminal"
  | "nextTerminal"
  | "prevTerminal"
  | "nextWorktree"
  | "prevWorktree"
  | "nextBlockedTerminal"
  | "terminalSwitcher"
  | "openFolder"
  | "toggleSidebar"
  | "splitRight"
  | "toggleMaximize"
  | "equalizePanes"
  | "nextPane"
  | "prevPane"
  | "quickOpen"
  | "showFiles"
  | "showChanges"
  | "showSearch";

export function matchShortcut(e: KeyboardEvent): Shortcut | null {
  if (e.type !== "keydown" || !e.ctrlKey || e.altKey || e.metaKey) return null;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (key === "Tab") return e.shiftKey ? "prevTerminal" : "nextTerminal";
  // Ctrl+P はファイルを開く（VS Code と同じ）。シェルの「前の履歴」には届かなくなる（↑ で代わりになる）
  if (key === "p") return "quickOpen";
  if (!e.shiftKey) return null;
  switch (key) {
    case "t":
      return "newTerminal";
    case "w":
      return "closeTerminal";
    case "o":
      return "openFolder";
    case "b":
      return "toggleSidebar";
    case "d":
      return "splitRight";
    case "z":
      return "toggleMaximize";
    // Ctrl+Shift+=（日本語の配列では = は Shift+- の位置。英語の配列では Shift+= で + になる）
    case "=":
    case "+":
      return "equalizePanes";
    case "e":
      return "showFiles";
    case "g":
      return "showChanges";
    case "f":
      return "showSearch";
    case "m":
      return "nextBlockedTerminal";
    case "l":
      return "terminalSwitcher";
    case "ArrowRight":
      return "nextPane";
    case "ArrowLeft":
      return "prevPane";
    case "ArrowDown":
      return "nextWorktree";
    case "ArrowUp":
      return "prevWorktree";
    default:
      return null;
  }
}
