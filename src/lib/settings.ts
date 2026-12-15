import { invoke } from "@tauri-apps/api/core";
import type { AgentCli } from "./agent";
import type { SavedLayout } from "./layout";

export interface RepoEntry {
  distro: string | null;
  path: string;
  selected: string | null;
}

export interface Settings {
  repos: RepoEntry[];
  active: number | null;
  /** 自動 fetch の間隔（分）。0 なら自動では fetch しない */
  fetch_interval_min: number;
  sidebar_mode: SidebarMode;
  sidebar_hidden: boolean;
  /** 差分の表示の形（左右に並べる・1 列） */
  diff_mode: DiffMode;
  /** 競合の解決を頼む AI の CLI（最後に選んだもの） */
  agent_cli: AgentCli;
  /** 区画の並び。なければ区画 1 つ */
  layout: SavedLayout | null;
}

export type SidebarMode = "branch" | "worktree" | "files" | "changes";

export type DiffMode = "split" | "unified";

/** 保存した設定。初めて起動したときは null */
export function loadSettings(): Promise<Settings | null> {
  return invoke<Settings | null>("load_settings");
}

export function saveSettings(settings: Settings): Promise<void> {
  return invoke<void>("save_settings", { settings });
}
