import type { ChiefBox, ChiefFile, ChiefPoll, TokenUsage } from "$lib/ipc/chief";
import type { AgentCli } from "$lib/domain/agent";
import type { DroppedPaths } from "$lib/ipc/drop";
import type { Change } from "$lib/ipc/files";
import type { GitOp, PullRequest, RepoStatus } from "$lib/ipc/git";

/** チーフと担当の CLI との受け渡し（id はチーフごと） */
export interface ChiefBackend {
  /** 受け渡しのフォルダを用意し、そのパスを返す */
  open(distro: string | null, id: string, places: string[]): Promise<ChiefBox>;
  /** 知らせが届くか、チーフの読んでいない数（unread）が変わるのを待つ。done は受け取り終えた知らせ */
  poll(distro: string | null, id: string, done: string[], unread: number): Promise<ChiefPoll>;
  write(distro: string | null, id: string, files: ChiefFile[]): Promise<void>;
  /** 前に置いた依頼の記録（なければ空） */
  load(distro: string | null, id: string): Promise<string>;
  /** 会話ごとに使ったトークン数（記録の見つからない会話は含まない） */
  usage(distro: string | null, sessions: { cli: AgentCli; id: string }[]): Promise<TokenUsage[]>;
  close(distro: string | null, id: string): Promise<void>;
}

/**
 * Repos が使うバックエンドの操作。画面の状態はこれを通してだけバックエンドを呼ぶ（Tauri の呼び出しに直接依存しない）。
 * 本物は src/lib/app/backends.ts で組み立てて渡し、テストでは差し替える
 */
export interface WorkspaceBackend {
  readonly chief: ChiefBackend;
  repoStatus(distro: string | null, path: string): Promise<RepoStatus>;
  repoFetch(distro: string | null, path: string, auto: boolean): Promise<boolean>;
  /** 手元の branch に対応する PR。取れなければ null */
  repoPullRequests(distro: string | null, path: string, auto: boolean): Promise<PullRequest[] | null>;
  repoOp(distro: string | null, path: string, op: GitOp): Promise<string>;
  openInGitKraken(distro: string | null, path: string): Promise<void>;
  gitChanges(distro: string | null, path: string): Promise<Change[]>;
  /** 対象の順に、破棄するときに照合する値を返す（1 件でも調べられなければ失敗） */
  gitPrepareDiscard(distro: string | null, worktree: string, changes: Change[]): Promise<string[]>;
  /** 対象の順に、破棄できなかった理由（できたら null）を返す */
  gitDiscard(
    distro: string | null,
    worktree: string,
    changes: Change[],
    snapshots: string[],
  ): Promise<(Error | null)[]>;
  revealInExplorer(distro: string, path: string, select: boolean): Promise<void>;
  writeText(text: string): Promise<void>;
  /** Meguri を見ていないときに知らせる（タスクバーの点滅と音） */
  alertUnseen(): void;
  /** エクスプローラーから落としたファイル（Windows のパス）を、ディストリビューションで読めるパスにして貼る文にする */
  droppedPaths(paths: string[], distro: string | null): Promise<DroppedPaths>;
  /**
   * クリップボードの画像をディストリビューションの一時フォルダに置き、ターミナルに貼る文（引用したパスと空白）にする。
   * 画像がなければ null
   */
  pasteImage(distro: string | null): Promise<string | null>;
}
