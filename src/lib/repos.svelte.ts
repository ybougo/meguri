import { writeText } from "./clipboard";
import type { Location } from "./folders";
import { openInGitKraken, repoFetch, repoOp, repoStatus, type GitOp, type RepoStatus, type Worktree } from "./git";
import type { RepoEntry } from "./settings";

/** worktree の中の 1 つのターミナル */
export interface TermTab {
  id: number;
  /** シェルが設定したタイトル（OSC 0/2）。未設定なら空 */
  title: string;
  /** 既定の名前（ターミナル 1、2…） */
  fallback: string;
  exited: boolean;
  /** 見ていない間に出力があった */
  unread: boolean;
}

/** worktree（git でなければフォルダ）ごとのターミナル */
export interface TermGroup {
  path: string;
  terms: TermTab[];
  activeTermId: number | null;
  /** ターミナルの既定の名前に付ける番号 */
  seq: number;
}

/** 上段のタブ 1 つ */
export interface Repo {
  id: number;
  /** null なら既定のディストリビューション */
  distro: string | null;
  /** WSL 側のパス。git ならメインの作業ツリー */
  path: string;
  status: RepoStatus | null;
  /** 状態を取れなかったときのエラー */
  error: string;
  fetchError: string;
  /** 最後に fetch を試みた時刻（ms） */
  fetchedAt: number | null;
  fetching: boolean;
  refreshing: boolean;
  /** 実行中の操作（pull など）。なければ空 */
  busy: string;
  /** 選んでいる worktree のパス */
  selected: string;
  groups: TermGroup[];
}

/** 左の一覧の 1 項目 */
/** ステータスバーに出す知らせ */
export interface Notice {
  text: string;
  error: boolean;
  /** マウスを乗せたときに出す全文 */
  detail: string;
}

export interface WorktreeItem {
  path: string;
  /** git の情報。git でないフォルダなら null */
  wt: Worktree | null;
  /** 一覧から消えたが、ターミナルが残っている */
  missing: boolean;
}

let nextId = 1;

export function baseName(path: string): string {
  if (path === "~" || path === "/") return path;
  return path.replace(/\/+$/, "").split("/").pop() || path;
}

export function termLabel(t: TermTab): string {
  return t.title || t.fallback;
}

export function worktreeItems(repo: Repo): WorktreeItem[] {
  const s = repo.status;
  const items: WorktreeItem[] =
    s?.kind === "repo"
      ? s.worktrees.filter((w) => !w.bare).map((w) => ({ path: w.path, wt: w, missing: false }))
      : [{ path: repo.path, wt: null, missing: false }];
  for (const g of repo.groups) {
    if (g.terms.length > 0 && !items.some((i) => i.path === g.path)) {
      items.push({ path: g.path, wt: null, missing: true });
    }
  }
  return items;
}

/** 選んでいる worktree の git の情報 */
export function currentWorktree(repo: Repo): Worktree | null {
  const s = repo.status;
  return s?.kind === "repo" ? (s.worktrees.find((w) => w.path === repo.selected) ?? null) : null;
}

export class Repos {
  list = $state<Repo[]>([]);
  activeId = $state<number | null>(null);
  notice = $state<Notice | null>(null);
  /** WSL 側に GitKraken が入っているか（入っていなければメニューに出さない） */
  hasGitKraken = $state(false);
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  /** 既定のディストリビューション名（distro が null のリポジトリと同じものか比べるのに使う） */
  defaultDistro: string | null = null;
  /** 設定を保存したいときに呼ばれる */
  onchange: () => void = () => {};

  get active(): Repo | null {
    return this.list.find((r) => r.id === this.activeId) ?? null;
  }

  find(repoId: number): Repo | undefined {
    return this.list.find((r) => r.id === repoId);
  }

  group(repo: Repo, path: string): TermGroup | undefined {
    return repo.groups.find((g) => g.path === path);
  }

  activeGroup(): TermGroup | undefined {
    const repo = this.active;
    return repo ? this.group(repo, repo.selected) : undefined;
  }

  private findTerm(repoId: number, path: string, termId: number): TermTab | undefined {
    const repo = this.find(repoId);
    return repo ? this.group(repo, path)?.terms.find((t) => t.id === termId) : undefined;
  }

  private sameDistro(a: string | null, b: string | null): boolean {
    return (a ?? this.defaultDistro) === (b ?? this.defaultDistro);
  }

  /** 保存用の形 */
  entries(): { repos: RepoEntry[]; active: number | null } {
    const repos = this.list.map((r) => ({ distro: r.distro, path: r.path, selected: r.selected }));
    const i = this.list.findIndex((r) => r.id === this.activeId);
    return { repos, active: i >= 0 ? i : null };
  }

  /** 保存したリポジトリを開き直す。ターミナルは表示するリポジトリの分だけ開く */
  async restore(entries: RepoEntry[], active: number | null) {
    for (const e of entries) {
      this.list.push(this.newRepo(e.distro, e.path, e.selected ?? e.path));
    }
    this.activeId = this.list[active ?? 0]?.id ?? this.list[0]?.id ?? null;
    await Promise.all(this.list.map((r) => this.refresh(r.id)));
    const repo = this.active;
    if (repo) this.selectWorktree(repo.id, repo.selected);
  }

  private newRepo(distro: string | null, path: string, selected: string): Repo {
    return {
      id: nextId++,
      distro,
      path,
      status: null,
      error: "",
      fetchError: "",
      fetchedAt: null,
      fetching: false,
      refreshing: false,
      busy: "",
      selected,
      groups: [],
    };
  }

  /**
   * フォルダを開く。同じリポジトリがすでに開いていれば、そのタブの該当する worktree に切り替える。
   * git なら、タブのパスはメインの作業ツリーにする
   */
  async open(loc: Location) {
    const known = this.list.find((r) => this.sameDistro(r.distro, loc.distro) && r.path === loc.path);
    if (known) {
      this.select(known.id);
      return;
    }
    let status: RepoStatus | null = null;
    let error = "";
    try {
      status = await repoStatus(loc.distro, loc.path);
    } catch (e) {
      error = String(e);
    }
    if (status?.kind === "no_dir") throw new Error(`フォルダが見つかりません: ${loc.path}`);

    if (status?.kind === "repo") {
      const common = status.common_dir;
      const same = this.list.find(
        (r) => r.status?.kind === "repo" && r.status.common_dir === common && this.sameDistro(r.distro, loc.distro),
      );
      if (same) {
        same.status = status;
        this.activeId = same.id;
        this.selectWorktree(same.id, status.toplevel);
        return;
      }
    }

    const main = status?.kind === "repo" ? status.worktrees.find((w) => w.is_main) : undefined;
    const path = main?.path ?? (status?.kind === "repo" ? status.toplevel : loc.path);
    const selected = status?.kind === "repo" ? status.toplevel : loc.path;
    const repo = this.newRepo(loc.distro, path, selected);
    repo.status = status;
    repo.error = error;
    this.list.push(repo);
    this.activeId = repo.id;
    this.selectWorktree(repo.id, selected);
    this.onchange();
  }

  select(repoId: number) {
    const repo = this.find(repoId);
    if (!repo) return;
    this.activeId = repoId;
    this.selectWorktree(repoId, repo.selected);
    void this.refresh(repoId);
  }

  closeRepo(repoId: number) {
    const i = this.list.findIndex((r) => r.id === repoId);
    if (i < 0) return;
    this.list.splice(i, 1);
    if (this.activeId === repoId) {
      const next = this.list[Math.min(i, this.list.length - 1)];
      this.activeId = null;
      if (next) this.select(next.id);
    }
    this.onchange();
  }

  /** worktree を選ぶ。初めて選んだ worktree ではターミナルを 1 つ開く */
  selectWorktree(repoId: number, path: string) {
    const repo = this.find(repoId);
    if (!repo) return;
    repo.selected = path;
    const group = this.group(repo, path);
    if (!group) {
      this.addTerminal(repoId, path);
    } else if (group.activeTermId != null) {
      this.selectTerminal(repoId, path, group.activeTermId);
    }
    this.onchange();
  }

  addTerminal(repoId: number, path: string) {
    const repo = this.find(repoId);
    if (!repo) return;
    let group = this.group(repo, path);
    if (!group) {
      repo.groups.push({ path, terms: [], activeTermId: null, seq: 0 });
      group = this.group(repo, path)!;
    }
    group.seq += 1;
    const id = nextId++;
    group.terms.push({ id, title: "", fallback: `ターミナル ${group.seq}`, exited: false, unread: false });
    group.activeTermId = id;
  }

  selectTerminal(repoId: number, path: string, termId: number) {
    const repo = this.find(repoId);
    const group = repo && this.group(repo, path);
    const t = group?.terms.find((t) => t.id === termId);
    if (!group || !t) return;
    group.activeTermId = termId;
    t.unread = false;
  }

  closeTerminal(repoId: number, path: string, termId: number) {
    const repo = this.find(repoId);
    const group = repo && this.group(repo, path);
    if (!group) return;
    const i = group.terms.findIndex((t) => t.id === termId);
    if (i < 0) return;
    group.terms.splice(i, 1);
    if (group.activeTermId === termId) {
      const next = group.terms[Math.min(i, group.terms.length - 1)];
      group.activeTermId = next?.id ?? null;
      if (next) next.unread = false;
    }
  }

  /** 表示中の worktree のターミナルを delta だけ移動する（端で折り返す） */
  cycleTerminal(delta: number) {
    const repo = this.active;
    const group = this.activeGroup();
    if (!repo || !group || group.terms.length === 0) return;
    const i = group.terms.findIndex((t) => t.id === group.activeTermId);
    const next = group.terms[(i + delta + group.terms.length) % group.terms.length];
    this.selectTerminal(repo.id, group.path, next.id);
  }

  /** 表示中のリポジトリの worktree を delta だけ移動する（端で折り返す） */
  cycleWorktree(delta: number) {
    const repo = this.active;
    if (!repo) return;
    const items = worktreeItems(repo);
    if (items.length === 0) return;
    const i = items.findIndex((it) => it.path === repo.selected);
    this.selectWorktree(repo.id, items[(i + delta + items.length) % items.length].path);
  }

  setTitle(repoId: number, path: string, termId: number, title: string) {
    const t = this.findTerm(repoId, path, termId);
    if (t) t.title = title.trim();
  }

  markExited(repoId: number, path: string, termId: number) {
    const t = this.findTerm(repoId, path, termId);
    if (t) t.exited = true;
  }

  /** 見ていないターミナルに出力があった */
  markUnread(repoId: number, path: string, termId: number) {
    const repo = this.find(repoId);
    const group = repo && this.group(repo, path);
    const t = group?.terms.find((t) => t.id === termId);
    if (!repo || !group || !t || t.unread) return;
    if (this.activeId === repoId && repo.selected === path && group.activeTermId === termId) return;
    t.unread = true;
  }

  /** worktree の一覧と状態を取り直す */
  async refresh(repoId: number) {
    const repo = this.find(repoId);
    if (!repo || repo.refreshing) return;
    repo.refreshing = true;
    try {
      repo.status = await repoStatus(repo.distro, repo.path);
      repo.error = repo.status.kind === "no_dir" ? `フォルダが見つかりません: ${repo.path}` : "";
    } catch (e) {
      repo.error = String(e);
    } finally {
      repo.refreshing = false;
    }
  }

  /** git fetch。失敗しても次の周期まで再試行しない */
  async fetch(repoId: number) {
    const repo = this.find(repoId);
    if (!repo || repo.fetching || repo.status?.kind !== "repo") return;
    repo.fetching = true;
    repo.fetchedAt = Date.now();
    try {
      await repoFetch(repo.distro, repo.path);
      repo.fetchError = "";
    } catch (e) {
      repo.fetchError = String(e);
    } finally {
      repo.fetching = false;
    }
    await this.refresh(repoId);
  }

  /** ステータスバーに知らせを出す。エラーでなければしばらくして消す */
  notify(text: string, error = false, detail = text) {
    this.notice = { text, error, detail };
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => (this.notice = null), error ? 20_000 : 6_000);
  }

  /** worktree で git の操作をして、結果を知らせる */
  async runOp(repoId: number, path: string, op: GitOp, label: string): Promise<boolean> {
    const repo = this.find(repoId);
    if (!repo || repo.busy) return false;
    repo.busy = label;
    let ok = false;
    try {
      const out = await repoOp(repo.distro, path, op);
      this.notify(out ? `${label}: ${out}` : `${label}しました`);
      ok = true;
    } catch (e) {
      const detail = String(e);
      const line = detail.split("\n").find((l) => /^(fatal|error):/.test(l.trim())) ?? detail.split("\n")[0];
      this.notify(`${label}に失敗: ${line.trim()}`, true, detail);
    } finally {
      repo.busy = "";
    }
    await this.refresh(repoId);
    return ok;
  }

  /**
   * ブランチに切り替える。別の worktree で使っているブランチなら、その worktree に移る。
   * 手元にないブランチ名でも、リモートに同じ名前があれば追跡ブランチを作って切り替える
   */
  async switchBranch(repoId: number, name: string) {
    const repo = this.find(repoId);
    const branch = name.trim();
    if (!repo || !branch || repo.status?.kind !== "repo") return;
    const known = repo.status.branches.find((b) => b.name === branch);
    if (known?.worktree) {
      if (known.worktree !== repo.selected) {
        this.selectWorktree(repoId, known.worktree);
        this.notify(`「${branch}」は別の worktree で使っているので、そちらに移りました`);
      }
      return;
    }
    await this.runOp(repoId, repo.selected, { op: "switch", branch }, `「${branch}」に切り替え`);
  }

  /** リモートのブランチから追跡ブランチを作って切り替える（`git switch --track origin/x`） */
  async trackBranch(repoId: number, remoteBranch: string) {
    const repo = this.find(repoId);
    if (!repo) return;
    await this.runOp(
      repoId,
      repo.selected,
      { op: "track", remote_branch: remoteBranch },
      `「${remoteBranch}」に切り替え`,
    );
  }

  /** GitKraken（WSL 側）で開く */
  async openGitKraken(repoId: number, path: string) {
    const repo = this.find(repoId);
    if (!repo) return;
    try {
      await openInGitKraken(repo.distro, path);
      this.notify(`GitKraken で開きます: ${path}`);
    } catch (e) {
      this.notify(`GitKraken を開けません: ${String(e).split("\n")[0]}`, true, String(e));
    }
  }

  /** クリップボードにコピーする */
  async copy(text: string, what: string) {
    try {
      await writeText(text);
      this.notify(`${what}をコピーしました: ${text}`);
    } catch (e) {
      this.notify(`コピーできません: ${e}`, true);
    }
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
