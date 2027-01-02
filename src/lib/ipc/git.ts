import { call } from "./invoke";
import type { GitOp } from "./bindings/GitOp";
import type { PullRequest } from "./bindings/PullRequest";
import type { RepoStatus } from "./bindings/RepoStatus";

export type { Branch } from "./bindings/Branch";
export type { Commit } from "./bindings/Commit";
export type { GitOp } from "./bindings/GitOp";
export type { PullRequest } from "./bindings/PullRequest";
export type { RemoteBranch } from "./bindings/RemoteBranch";
export type { RepoStatus } from "./bindings/RepoStatus";
export type { Stash } from "./bindings/Stash";
export type { Upstream } from "./bindings/Upstream";
export type { Worktree } from "./bindings/Worktree";

export function repoStatus(distro: string | null, path: string): Promise<RepoStatus> {
  return call("repo_status", { distro, path });
}

/**
 * git fetch。auto（定期的な自動 fetch）のときは、リポジトリの設定に通信のための外部コマンドなどの指定があれば
 * 通信せずに false を返す
 */
export function repoFetch(distro: string | null, path: string, auto: boolean): Promise<boolean> {
  return call("repo_fetch", { distro, path, auto });
}

/** 手元の branch に対応する GitHub の PR。取れなかった（gh が使えない・通信できないなど）ときは null */
export function repoPullRequests(distro: string | null, path: string, auto: boolean): Promise<PullRequest[] | null> {
  return call("repo_pull_requests", { distro, path, auto });
}

/**
 * worktree で git の操作をする。成功したら git の出力の最後の行を返す。
 * reset は、確認した後にブランチや HEAD が変わっていれば stale のエラーで止まる
 */
export function repoOp(distro: string | null, path: string, op: GitOp): Promise<string> {
  return call("repo_op", { distro, path, op });
}

export function gitKrakenAvailable(distro: string | null = null): Promise<boolean> {
  return call("gitkraken_available", { distro });
}

/** GitKraken（WSL 側に入っているもの）でリポジトリを開き、そのウィンドウを前に出す */
export function openInGitKraken(distro: string | null, path: string): Promise<void> {
  return call("open_in_gitkraken", { distro, path });
}
