import type { Pin } from "$lib/ipc/settings";
import type { NoteRepo } from "./notes.svelte";

export type PinKind = Pin["kind"];

/**
 * 左の一覧でピン留めした worktree（パス）と branch（名前）。メモと同じく、どのワークスペースから開いても同じリポジトリなら
 * 同じものを出すよう、ワークスペースをまたいで 1 つだけ持つ。並びはピン留めした順
 */
export class Pins {
  list = $state<Pin[]>([]);

  /** 保存したいときに呼ばれる */
  onchange: () => void = () => {};

  /** リポジトリごとの、一覧に合わせた問い合わせのうちいちばん新しい番号（画面の描き直しには使わない） */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  private readonly synced = new Map<string, number>();
  /** 一覧から消えたと疑っているピン留めと、疑ったときに出していた問い合わせのいちばん新しい番号（同じく） */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  private readonly doubted = new Map<string, number>();
  /** リポジトリごとの、動かしている branch の名前の変更の数（同じく） */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  private readonly renaming = new Map<string, number>();

  /** リポジトリでピン留めした名前（ピン留めした順） */
  names(repo: NoteRepo | null, kind: PinKind): string[] {
    return this.list.filter((p) => isOf(p, repo, kind)).map((p) => p.name);
  }

  /** ピン留めする・外す */
  toggle(repo: NoteRepo, kind: PinKind, name: string) {
    const rest = this.list.filter((p) => !(isOf(p, repo, kind) && p.name === name));
    if (rest.length === this.list.length) rest.push({ distro: repo.distro, common_dir: repo.commonDir, kind, name });
    this.list = rest;
    this.doubted.delete(pinKey(repo, kind, name));
    this.onchange();
  }

  /**
   * リポジトリの一覧（listed）に合わせ、消えた worktree・branch のピン留めを消す（同じ名前で作り直したものが、
   * ピン留めされて出ないように）。メモと同じく、すぐには消さずに疑いを付け、その後に始めた問い合わせの答えにもなければ
   * 消す。ticket は答えの問い合わせの番号、latest は出した問い合わせのいちばん新しい番号。確かめるための問い合わせが
   * 要るなら true（呼ぶ側で取り直す）
   */
  sync(repo: NoteRepo, listed: Record<PinKind, string[]>, ticket: number, latest: number): boolean {
    const key = repoKey(repo);
    // 名前を変えている間と、先に始めた問い合わせの答えが後から届いたときは使わない
    if (this.renaming.get(key) || (this.synced.get(key) ?? 0) > ticket) return false;
    this.synced.set(key, ticket);
    let confirm = false;
    const kept = this.list.filter((p) => {
      if (!isOf(p, repo, p.kind)) return true;
      const id = pinKey(repo, p.kind, p.name);
      // git が branch の一覧を出せなかったときも空で届くので、空なら消えたとはみなさない
      if (listed[p.kind].length === 0 || listed[p.kind].includes(p.name)) {
        this.doubted.delete(id);
        return true;
      }
      const since = this.doubted.get(id);
      if (since === undefined) {
        this.doubted.set(id, latest);
        confirm = true;
        return true;
      }
      if (ticket <= since) return true;
      this.doubted.delete(id);
      return false;
    });
    if (kept.length < this.list.length) {
      this.list = kept;
      this.onchange();
    }
    return confirm;
  }

  /**
   * branch の名前を変える操作（run）を動かし、成功したらピン留めを同じ順のまま新しい名前に移す（新しい名前の古い
   * ピン留めは除く）。動かしている間は、取り直した一覧で前の名前のピン留めを消さない
   */
  async renameBranch<T>(repo: NoteRepo, from: string, to: string, run: () => Promise<T>): Promise<T> {
    const key = repoKey(repo);
    this.renaming.set(key, (this.renaming.get(key) ?? 0) + 1);
    try {
      const result = await run();
      if (from !== to && this.names(repo, "branch").includes(from)) {
        this.list = this.list
          .filter((p) => !(isOf(p, repo, "branch") && p.name === to))
          .map((p) => (isOf(p, repo, "branch") && p.name === from ? { ...p, name: to } : p));
        // 新しい名前が前に消えたと疑われていても、変える前の一覧で消さないように
        this.doubted.delete(pinKey(repo, "branch", to));
        this.onchange();
      }
      return result;
    } finally {
      this.renaming.set(key, (this.renaming.get(key) ?? 1) - 1);
    }
  }

  load(pins: Pin[]) {
    this.list = pins;
  }

  entries(): Pin[] {
    return this.list.map((p) => ({ ...p }));
  }
}

function repoKey(repo: NoteRepo): string {
  return `${repo.distro}\0${repo.commonDir}`;
}

function pinKey(repo: NoteRepo, kind: PinKind, name: string): string {
  return `${repoKey(repo)}\0${kind}\0${name}`;
}

function isOf(p: Pin, repo: NoteRepo | null, kind: PinKind): boolean {
  return p.kind === kind && p.distro === repo?.distro && p.common_dir === repo.commonDir;
}
