/** アプリのキー操作。ターミナルには渡さない */
export type Shortcut =
  | "newTerminal"
  | "closeTerminal"
  | "nextTerminal"
  | "prevTerminal"
  | "nextWorktree"
  | "prevWorktree"
  | "openFolder"
  | "toggleSidebar"
  | "splitRight"
  | "nextPane"
  | "prevPane";

export function matchShortcut(e: KeyboardEvent): Shortcut | null {
  if (e.type !== "keydown" || !e.ctrlKey || e.altKey || e.metaKey) return null;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (key === "Tab") return e.shiftKey ? "prevTerminal" : "nextTerminal";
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
