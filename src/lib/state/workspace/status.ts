import { tr } from "$lib/i18n/i18n.svelte";
import type { RepoStatus } from "$lib/ipc/git";
import { coalesce } from "$lib/state/poll.svelte";
import type { Repo } from "./types";
import { WorkspaceBase } from "./base.svelte";

/** リポジトリの git の状態の取り直しと fetch */
export abstract class WorkspaceStatus extends WorkspaceBase {
  /** リポジトリごとの、最後に入れ替えた状態の JSON（画面の描き直しには使わない） */
  private readonly statusJson = new WeakMap<Repo, string>();

  /** リポジトリ（ID）ごとの状態の取り直し（画面の描き直しには使わない） */
  private readonly refreshers = new Map<number, () => Promise<void>>();

  /**
   * 状態を入れ替える。前と同じなら入れ替えない（定期的に取り直すたびに一覧を描き直さない）。
   * 前の状態は JSON で覚えておき、比べるたびに状態をたどらずに済ませる
   */
  protected setRepoStatus(repo: Repo, status: RepoStatus | null) {
    const json = JSON.stringify(status);
    if (repo.status !== null && this.statusJson.get(repo) === json) return;
    this.statusJson.set(repo, json);
    repo.status = status;
  }

  /**
   * worktree の一覧と状態を取り直す。リポジトリごとに 1 本ずつ動かし、取り直している間に頼まれたら（pull の後など）
   * 終わった後にもう一度取り直す
   */
  refresh(repoId: number): Promise<void> {
    let run = this.refreshers.get(repoId);
    if (!run) {
      run = coalesce(async () => {
        const repo = this.find(repoId);
        if (!repo) return;
        try {
          const status = await this.backend.repoStatus(repo.distro, repo.path);
          this.setRepoStatus(repo, status);
          repo.error = status.kind === "no_dir" ? tr("フォルダが見つかりません: {0}", repo.path) : "";
        } catch (e) {
          repo.error = String(e);
        }
      });
      this.refreshers.set(repoId, run);
    }
    return run();
  }

  /** 閉じたリポジトリの取り直しを忘れる */
  protected forgetRefresh(repoId: number) {
    this.refreshers.delete(repoId);
  }

  /** git fetch。失敗しても次の周期まで再試行しない */
  async fetch(repoId: number) {
    const repo = this.find(repoId);
    if (!repo || repo.fetching || repo.status?.kind !== "repo") return;
    repo.fetching = true;
    repo.fetchedAt = Date.now();
    try {
      await this.backend.repoFetch(repo.distro, repo.path);
      repo.fetchError = "";
    } catch (e) {
      repo.fetchError = String(e);
    } finally {
      repo.fetching = false;
    }
    await this.refresh(repoId);
  }

  /** fetch の間隔を過ぎたリポジトリを順に fetch する */
  async fetchDue(intervalMin: number) {
    if (intervalMin <= 0) return;
    const due = this.list.filter(
      (r) => r.status?.kind === "repo" && (r.fetchedAt == null || Date.now() - r.fetchedAt >= intervalMin * 60_000),
    );
    for (const r of due) await this.fetch(r.id);
  }
}
