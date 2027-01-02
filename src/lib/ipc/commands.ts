import type { AppError } from "./bindings/AppError";
import type { Channel } from "@tauri-apps/api/core";
import type { BranchChanges } from "./bindings/BranchChanges";
import type { Change } from "./bindings/Change";
import type { ChiefBox } from "./bindings/ChiefBox";
import type { ChiefFile } from "./bindings/ChiefFile";
import type { ChiefPoll } from "./bindings/ChiefPoll";
import type { TokenUsage } from "./bindings/TokenUsage";
import type { UsageSession } from "./bindings/UsageSession";
import type { DirEntry } from "./bindings/DirEntry";
import type { DroppedPaths } from "./bindings/DroppedPaths";
import type { PtyOpened } from "./bindings/PtyOpened";
import type { FileText } from "./bindings/FileText";
import type { GitOp } from "./bindings/GitOp";
import type { PullRequest } from "./bindings/PullRequest";
import type { RepoStatus } from "./bindings/RepoStatus";
import type { SearchQuery } from "./bindings/SearchQuery";
import type { SearchResult } from "./bindings/SearchResult";
import type { Settings } from "./bindings/Settings";

type None = Record<string, never>;

/** WSL のホーム（既定のディストリビューションの名前とホームディレクトリ） */
export interface WslHome {
  distro: string;
  home: string;
}

/** フォルダ選択ダイアログで選んだ場所 */
export interface Location {
  /** null なら既定のディストリビューション */
  distro: string | null;
  path: string;
}

export interface PtyOpenRequest {
  /** WSL のディストリビューション。null なら既定 */
  distro: string | null;
  /** WSL 側の作業ディレクトリ（`~` か絶対パス） */
  cwd: string;
  cols: number;
  rows: number;
  /** プロンプトを出す前にシェルが実行するコマンド（起動プリセット・エージェントへの依頼） */
  startupCommand: string | null;
}

/** PTY の Channel に届くもの。出力は生のバイト列、最後にシェルの終了 */
export type PtyEvent = ArrayBuffer | { code: number | null };

/** 起動の段階が終わった時刻（画面のページを読み込み始めてからのミリ秒）。終わっていなければ null */
export interface StartupTimes {
  mounted: number | null;
  settings: number | null;
  defaults: number | null;
  shown: number | null;
  statuses: number | null;
}

/**
 * バックエンド（src-tauri の generate_handler!）のコマンド。引数の名前は Tauri の決まりで camelCase にする
 * （Rust の snake_case の引数に直して渡る）
 */
export interface Commands {
  pty_open: { args: { req: PtyOpenRequest; onEvent: Channel<PtyEvent> }; result: PtyOpened };
  pty_preset_commands: { args: { distro: string | null; cwd: string }; result: string[] };
  pty_write: { args: { id: number; data: string }; result: void };
  pty_resize: { args: { id: number; cols: number; rows: number }; result: void };
  pty_kill: { args: { id: number }; result: void };
  pty_kill_all: { args: None; result: void };
  clipboard_read_text: { args: None; result: string | null };
  clipboard_write_text: { args: { text: string }; result: void };
  clipboard_sequence: { args: None; result: number | null };
  clipboard_paste_image: { args: { distro: string | null }; result: string | null };
  chief_open: { args: { distro: string | null; id: string; places: string[] }; result: ChiefBox };
  chief_poll: { args: { distro: string | null; id: string; done: string[]; unread: number }; result: ChiefPoll };
  chief_write: { args: { distro: string | null; id: string; files: ChiefFile[] }; result: void };
  chief_usage: { args: { distro: string | null; sessions: UsageSession[] }; result: TokenUsage[] };
  chief_load: { args: { distro: string | null; id: string }; result: string };
  chief_close: { args: { distro: string | null; id: string }; result: void };
  read_text_file: { args: { distro: string; path: string; linkText: boolean }; result: FileText };
  write_text_file: { args: { distro: string; path: string; text: string; expected: number | null }; result: number };
  replace_text_file: {
    args: { distro: string; root: string; path: string; original: string; text: string };
    result: number;
  };
  file_mtime: { args: { distro: string; path: string }; result: number | null };
  file_stamp: { args: { distro: string; path: string }; result: string | null };
  real_path: { args: { distro: string; path: string }; result: string | null };
  list_dir: { args: { distro: string; path: string }; result: DirEntry[] };
  list_files: { args: { distro: string | null; path: string }; result: string[] };
  search_text: { args: { distro: string | null; path: string; query: SearchQuery }; result: SearchResult };
  git_changes: { args: { distro: string | null; path: string }; result: Change[] };
  git_branch_changes: { args: { distro: string | null; path: string }; result: BranchChanges | null };
  git_show_text: {
    args: { distro: string | null; worktree: string; rev: string; path: string };
    result: string | null;
  };
  git_prepare_discard: { args: { distro: string | null; worktree: string; changes: Change[] }; result: string[] };
  git_discard: {
    args: { distro: string | null; worktree: string; changes: Change[]; snapshots: string[] };
    result: (AppError | null)[];
  };
  wsl_home: { args: { distro: string | null }; result: WslHome };
  pick_directory: { args: { distro: string | null; start: string | null }; result: Location | null };
  dropped_paths: { args: { paths: string[]; distro: string | null }; result: DroppedPaths };
  repo_status: { args: { distro: string | null; path: string }; result: RepoStatus };
  repo_fetch: { args: { distro: string | null; path: string; auto: boolean }; result: boolean };
  repo_pull_requests: { args: { distro: string | null; path: string; auto: boolean }; result: PullRequest[] | null };
  repo_op: { args: { distro: string | null; path: string; op: GitOp }; result: string };
  open_in_gitkraken: { args: { distro: string | null; path: string }; result: void };
  gitkraken_available: { args: { distro: string | null }; result: boolean };
  load_settings: { args: None; result: Settings | null };
  save_settings: { args: { settings: Settings }; result: void };
  open_url: { args: { url: string }; result: void };
  reveal_in_explorer: { args: { distro: string; path: string; select: boolean }; result: void };
  alert_unseen: { args: None; result: void };
  log_startup: { args: { times: StartupTimes; now: number }; result: void };
}

/** コマンドの名前の一覧（バックエンドの一覧と同じかをテストで確かめる。Commands に足したらここにも足す） */
export const COMMAND_NAMES = {
  pty_open: true,
  pty_preset_commands: true,
  pty_write: true,
  pty_resize: true,
  pty_kill: true,
  pty_kill_all: true,
  clipboard_read_text: true,
  clipboard_write_text: true,
  clipboard_sequence: true,
  clipboard_paste_image: true,
  chief_open: true,
  chief_poll: true,
  chief_write: true,
  chief_load: true,
  chief_usage: true,
  chief_close: true,
  read_text_file: true,
  write_text_file: true,
  replace_text_file: true,
  real_path: true,
  file_mtime: true,
  file_stamp: true,
  list_dir: true,
  list_files: true,
  search_text: true,
  git_changes: true,
  git_branch_changes: true,
  git_show_text: true,
  git_prepare_discard: true,
  git_discard: true,
  wsl_home: true,
  pick_directory: true,
  dropped_paths: true,
  repo_status: true,
  repo_fetch: true,
  repo_pull_requests: true,
  repo_op: true,
  open_in_gitkraken: true,
  gitkraken_available: true,
  load_settings: true,
  save_settings: true,
  open_url: true,
  reveal_in_explorer: true,
  alert_unseen: true,
  log_startup: true,
} as const satisfies Record<keyof Commands, true>;
