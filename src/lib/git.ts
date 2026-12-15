import { invoke } from "@tauri-apps/api/core";

export interface Commit {
  hash: string;
  /** UNIX 時刻（秒） */
  time: number;
  subject: string;
}

export interface Upstream {
  /** 例: origin/main */
  name: string;
  ahead: number;
  behind: number;
}

export interface Worktree {
  path: string;
  is_main: boolean;
  detached: boolean;
  bare: boolean;
  prunable: boolean;
  locked: boolean;
  branch: string | null;
  head: string | null;
  commit: Commit | null;
  upstream: Upstream | null;
  /** 未コミットの変更（未追跡を含む）の数 */
  dirty: number;
}

export interface Branch {
  name: string;
  upstream: Upstream | null;
  /** 上流のブランチが消えている */
  upstream_gone: boolean;
  commit: Commit | null;
  /** このブランチを使っている worktree のパス */
  worktree: string | null;
}

export interface RemoteBranch {
  /** 例: origin/feat/x */
  name: string;
  /** 例: origin */
  remote: string;
  /** remote を除いた名前。例: feat/x */
  branch: string;
  commit: Commit | null;
}

/** stash（新しい順。すべての worktree で共有している） */
export interface Stash {
  /** stash のコミット（40 桁）。pop するものはこれで指す */
  hash: string;
  /** UNIX 時刻（しまった日時） */
  time: number;
  /** しまったときのブランチ。detached HEAD でしまったものは null */
  branch: string | null;
  /** git が付けた説明（例: `WIP on main: 1a2b3c4 件名`） */
  subject: string;
}

export type RepoStatus =
  | { kind: "no_dir" }
  | { kind: "not_git" }
  | {
      kind: "repo";
      common_dir: string;
      toplevel: string;
      worktrees: Worktree[];
      branches: Branch[];
      remote_branches: RemoteBranch[];
      stashes: Stash[];
    };

export type GitOp =
  | { op: "pull" }
  | { op: "reset_to_upstream" }
  | { op: "switch"; branch: string }
  | { op: "track"; remote_branch: string }
  | { op: "stash" }
  | { op: "stash_pop"; hash: string };

export function repoStatus(distro: string | null, path: string): Promise<RepoStatus> {
  return invoke<RepoStatus>("repo_status", { distro, path });
}

export function repoFetch(distro: string | null, path: string): Promise<void> {
  return invoke<void>("repo_fetch", { distro, path });
}

/** worktree で git の操作をする。成功したら git の出力の最後の行を返す */
export function repoOp(distro: string | null, path: string, op: GitOp): Promise<string> {
  return invoke<string>("repo_op", { distro, path, op });
}

export function gitKrakenAvailable(distro: string | null = null): Promise<boolean> {
  return invoke<boolean>("gitkraken_available", { distro });
}

/** GitKraken（WSL 側に入っているもの）でリポジトリを開き、そのウィンドウを前に出す */
export function openInGitKraken(distro: string | null, path: string): Promise<void> {
  return invoke<void>("open_in_gitkraken", { distro, path });
}
