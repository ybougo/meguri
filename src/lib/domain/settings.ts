/** 設定の値のうち、画面で選ぶもの。保存した文字列は読むときに確かめる（知らない値は既定に戻す） */

export type SidebarMode = "chief" | "branch" | "worktree" | "files" | "changes" | "search";

export type DiffMode = "split" | "unified";

const SIDEBAR_MODES: readonly SidebarMode[] = ["chief", "branch", "worktree", "files", "changes", "search"];

export function toSidebarMode(value: string): SidebarMode {
  return SIDEBAR_MODES.find((m) => m === value) ?? "branch";
}

export function toDiffMode(value: string): DiffMode {
  return value === "unified" ? "unified" : "split";
}

/** ターミナルに送れる 1 行のコマンド */
export function isTerminalCommand(command: string): boolean {
  return Boolean(command.trim()) && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(command);
}
