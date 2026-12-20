import type { DroppedPaths } from "$lib/ipc/drop";
import type { Change } from "$lib/ipc/files";
import type { GitOp, RepoStatus } from "$lib/ipc/git";

/**
 * Repos が使うバックエンドの操作。画面の状態はこれを通してだけバックエンドを呼ぶ（Tauri の呼び出しに直接依存しない）。
 * 本物は src/lib/app/backends.ts で組み立てて渡し、テストでは差し替える
 */
export interface WorkspaceBackend {
  repoStatus(distro: string | null, path: string): Promise<RepoStatus>;
  repoFetch(distro: string | null, path: string, auto: boolean): Promise<boolean>;
  repoOp(distro: string | null, path: string, op: GitOp): Promise<string>;
  openInGitKraken(distro: string | null, path: string): Promise<void>;
  gitChanges(distro: string | null, path: string): Promise<Change[]>;
  gitPrepareDiscard(distro: string | null, worktree: string, change: Change): Promise<string>;
  gitDiscard(distro: string | null, worktree: string, change: Change, snapshot: string): Promise<void>;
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
