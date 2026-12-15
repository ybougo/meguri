import { invoke } from "@tauri-apps/api/core";
import type { AgentCli } from "./agent";
import type { Language } from "./i18n.svelte";
import type { Theme } from "./theme.svelte";
import type { SavedLayout } from "./layout";

export interface RepoEntry {
  distro: string | null;
  path: string;
  selected: string | null;
}

export interface TerminalPreset {
  name: string;
  command: string;
}

export interface RepoTerminalPresets {
  distro: string | null;
  path: string;
  presets: TerminalPreset[];
}

/** ターミナルに送れる 1 行のコマンド */
export function isTerminalCommand(command: string): boolean {
  return Boolean(command.trim()) && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(command);
}

export interface Settings {
  repos: RepoEntry[];
  active: number | null;
  language: Language;
  /** 画面の明るさ（OS に合わせる・ライト・ダーク） */
  theme: Theme;
  /** 自動 fetch の間隔（分）。0 なら自動では fetch しない */
  fetch_interval_min: number;
  sidebar_mode: SidebarMode;
  sidebar_hidden: boolean;
  /** 左の一覧の幅（px） */
  sidebar_width: number;
  /** 差分の表示の形（左右に並べる・1 列） */
  diff_mode: DiffMode;
  /** エージェントに頼むときに起動する CLI（最後に選んだもの） */
  agent_cli: AgentCli;
  /** リポジトリを閉じても残す起動プリセット */
  terminal_presets: RepoTerminalPresets[];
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
