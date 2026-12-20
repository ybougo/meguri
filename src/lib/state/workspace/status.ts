import { tr } from "$lib/i18n/i18n.svelte";
import type { RepoStatus } from "$lib/ipc/git";
import { coalesce } from "$lib/state/poll.svelte";
import type { Repo } from "./types";
import { baseName } from "./labels";
import { WorkspaceBase } from "./base.svelte";

/**
 * git の状態から、タブのパス（メインの作業ツリー）と選ぶ worktree を決める。`folder` は開いたフォルダ。
 * .git の中や bare のリポジトリを開いたときは作業ツリーのルートがない（toplevel が空）。そのときは
 * メインの作業ツリー（bare ならほかの worktree）を選び、どれもなければ開いたフォルダのままにする。git でなければ開いたフォルダ
 */
export function repoRoots(status: RepoStatus | null, folder: string): { path: string; selected: string } {
  const worktrees = status?.kind === "repo" ? status.worktrees.filter((w) => !w.bare) : [];
  const main = worktrees.find((w) => w.is_main);
  const toplevel = status?.kind === "repo" ? status.toplevel : "";
  return {
    path: main?.path ?? (toplevel || folder),
    selected: toplevel || main?.path || worktrees[0]?.path || folder,
  };
}

/**
 * フォルダ 1 つとして開いたタブ（開いたときは git がなかった）が、git のリポジトリの中のサブフォルダと分かったら、
 * そのリポジトリの作業ツリーのルート。そうでなければ null。
 * git の機能は worktree のルートからのパスを使うので、サブフォルダのままでは使えない。区画とターミナルはパスで
 * 結び付いているので、後からルートに移すと、動いているターミナルを作り直してしまう。そこで、このタブはフォルダのまま
 * にして、リポジトリを別に開くよう案内する。git のタブのパスはメインの作業ツリー（bare なら開いたフォルダ）なので当たらない
 */
export function enclosingRepo(status: RepoStatus, path: string): string | null {
  if (status.kind !== "repo" || status.worktrees.some((w) => w.path === path)) return null;
  const roots = repoRoots(status, path);
  return roots.path === path ? null : roots.selected;
}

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
  protected setRepoStatus(repo: Repo, status: RepoStatus | null, ticket: number) {
    // 一覧から消えた worktree のメモを消す（作成を頼んだところのものは、一覧に出るまで残す）。メモはワークスペースを
    // またいで共通なので、このタブの前の状態と同じ答えでも照らし合わせる（ほかのタブが pending を外した後に消えたものも消す）
    if (status?.kind === "repo") {
      const key = this.noteRepo({ ...repo, status });
      const paths = status.worktrees.map((w) => w.path);
      // 消えたと疑ったメモは、もう一度取り直して確かめてから消す
      if (key && this.notes.sync(key, paths, ticket)) void this.refresh(repo.id);
    }
    const json = JSON.stringify(status);
    if (repo.status !== null && this.statusJson.get(repo) === json) return;
    this.statusJson.set(repo, json);
    repo.status = status;
    this.statusChanged();
  }

  /** 状態を入れ替えた後に、区画の側で見直すことがあれば（消えた worktree を出している区画など） */
  protected statusChanged() {}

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
          const ticket = this.notes.ticket();
          const status = await this.backend.repoStatus(repo.distro, repo.path);
          repo.enclosingRepo = enclosingRepo(status, repo.path);
          this.setRepoStatus(repo, repo.enclosingRepo === null ? status : { kind: "not_git" }, ticket);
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

  /**
   * git fetch。失敗しても次の周期まで再試行しない。auto は定期的な自動 fetch で、リポジトリの設定に通信のための
   * 外部コマンドの指定があれば通信しない（設定を直せば次の周期から fetch する）
   */
  async fetch(repoId: number, auto = false) {
    const repo = this.find(repoId);
    if (!repo || repo.fetching || repo.status?.kind !== "repo") return;
    repo.fetching = true;
    repo.fetchedAt = Date.now();
    try {
      const fetched = await this.backend.repoFetch(repo.distro, repo.path, auto);
      if (auto) repo.autoFetchBlocked = !fetched;
      repo.fetchError = "";
      // 手で押した fetch は、終わったことを知らせる（自動 fetch は知らせない）
      // 知らせはほかのリポジトリを出しているときにも出るので、どのリポジトリかを添える
      if (!auto) this.notify(tr("{0} を fetch しました", baseName(repo.path)));
    } catch (e) {
      repo.fetchError = String(e);
      if (!auto) this.notifyError(tr("{0} の fetch に失敗", baseName(repo.path)), e);
    } finally {
      repo.fetching = false;
    }
    await this.refresh(repoId);
  }

  /** fetch の間隔を過ぎたリポジトリを順に fetch する */
  async fetchDue(intervalMin: number) {
    if (intervalMin <= 0) return;
    const due = this.list.filter(
      (r) =>
        r.status?.kind === "repo" &&
        !r.fetching &&
        (r.fetchedAt == null || Date.now() - r.fetchedAt >= intervalMin * 60_000),
    );
    for (const r of due) await this.fetch(r.id, true);
  }

  /**
   * ほかのワークスペースで開いている同じリポジトリを fetch した結果を写し、状態を取り直す（同じリポジトリを
   * 2 回 fetch しないように）。このタブで fetch している最中か、このタブに記録した fetch のほうが新しければ
   * （後から手で fetch したものなど）写さない
   */
  async adoptFetch(repoId: number, from: Pick<Repo, "fetchedAt" | "autoFetchBlocked" | "fetchError">) {
    const repo = this.find(repoId);
    if (!repo || repo.fetching || from.fetchedAt == null) return;
    if (repo.fetchedAt != null && repo.fetchedAt >= from.fetchedAt) return;
    repo.fetchedAt = from.fetchedAt;
    repo.autoFetchBlocked = from.autoFetchBlocked;
    repo.fetchError = from.fetchError;
    await this.refresh(repoId);
  }
}
