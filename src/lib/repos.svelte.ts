import { mostUrgent, type AgentStatus } from "./agentStatus";
import { writeText } from "./clipboard";
import type { DragSource } from "./drag.svelte";
import type { Location } from "./folders";
import { openInGitKraken, repoFetch, repoOp, repoStatus, type GitOp, type RepoStatus, type Worktree } from "./git";
import {
  insertPane,
  paneIds,
  removePane,
  type LayoutNode,
  type SavedLayout,
  type SavedNode,
  type Side,
  type Zone,
} from "./layout";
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
  /** 中のプログラムが知らせた状態（OSC 7501）。知らせがなければ null */
  status: AgentStatus | null;
  /** 出している区画。どの区画にもなければ null（裏で動き続けている） */
  pane: number | null;
}

/** 区画（VS Code のエディタグループ）。1 つの worktree のターミナルを出す */
export interface Pane {
  id: number;
  repoId: number;
  /** 出している worktree のパス */
  path: string;
  /** 画面に出しているターミナル */
  activeTermId: number | null;
}

/** worktree（git でなければフォルダ）ごとのターミナル */
export interface TermGroup {
  path: string;
  terms: TermTab[];
  /** 最後に選んだターミナル（区画に出し直すときに選ぶ） */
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
  /** フォーカスしている区画のリポジトリ */
  activeId = $state<number | null>(null);
  /** 区画（VS Code のエディタグループ）。1 つの区画に 1 つの worktree のターミナルを出す */
  panes = $state<Pane[]>([]);
  /** 区画の並び */
  layout = $state<LayoutNode | null>(null);
  focusedPaneId = $state<number | null>(null);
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

  get focusedPane(): Pane | null {
    return this.panes.find((p) => p.id === this.focusedPaneId) ?? null;
  }

  find(repoId: number): Repo | undefined {
    return this.list.find((r) => r.id === repoId);
  }

  group(repo: Repo, path: string): TermGroup | undefined {
    return repo.groups.find((g) => g.path === path);
  }

  pane(paneId: number | null): Pane | undefined {
    return this.panes.find((p) => p.id === paneId);
  }

  /** 区画に出しているターミナル（タブの順） */
  termsIn(pane: Pane): TermTab[] {
    const repo = this.find(pane.repoId);
    const group = repo && this.group(repo, pane.path);
    return group?.terms.filter((t) => t.pane === pane.id) ?? [];
  }

  /** ターミナルが画面に出ているか */
  visible(t: TermTab): boolean {
    return t.pane != null && this.pane(t.pane)?.activeTermId === t.id;
  }

  /** worktree をどこかの区画に出しているか */
  isShown(repoId: number, path: string): boolean {
    return this.panes.some((p) => p.repoId === repoId && p.path === path);
  }

  private findTerm(repoId: number, path: string, termId: number): TermTab | undefined {
    const repo = this.find(repoId);
    return repo ? this.group(repo, path)?.terms.find((t) => t.id === termId) : undefined;
  }

  private termById(termId: number): { repo: Repo; group: TermGroup; term: TermTab } | undefined {
    for (const repo of this.list) {
      for (const group of repo.groups) {
        const term = group.terms.find((t) => t.id === termId);
        if (term) return { repo, group, term };
      }
    }
    return undefined;
  }

  private sameDistro(a: string | null, b: string | null): boolean {
    return (a ?? this.defaultDistro) === (b ?? this.defaultDistro);
  }

  /** 保存用の形 */
  entries(): { repos: RepoEntry[]; active: number | null; layout: SavedLayout | null } {
    const repos = this.list.map((r) => ({ distro: r.distro, path: r.path, selected: r.selected }));
    const i = this.list.findIndex((r) => r.id === this.activeId);
    const save = (node: LayoutNode): SavedNode | null => {
      if (node.kind === "pane") {
        const p = this.pane(node.id);
        const repo = p ? this.list.findIndex((r) => r.id === p.repoId) : -1;
        return p && repo >= 0 ? { pane: { repo, path: p.path } } : null;
      }
      const children = node.children.map(save);
      if (children.some((c) => c === null)) return null;
      return { dir: node.dir, sizes: [...node.sizes], children: children as SavedNode[] };
    };
    const root = this.layout && save(this.layout);
    const focused = Math.max(0, paneIds(this.layout).indexOf(this.focusedPaneId ?? -1));
    return { repos, active: i >= 0 ? i : null, layout: root ? { root, focused } : null };
  }

  /** 保存したリポジトリと区画の並びを開き直す。ターミナルは区画に出す worktree の分だけ開く */
  async restore(entries: RepoEntry[], active: number | null, saved: SavedLayout | null) {
    for (const e of entries) {
      this.list.push(this.newRepo(e.distro, e.path, e.selected ?? e.path));
    }
    await Promise.all(this.list.map((r) => this.refresh(r.id)));

    const shows: { pane: Pane; repoId: number; path: string }[] = [];
    const load = (node: SavedNode): LayoutNode | null => {
      if ("pane" in node) {
        const repo = this.list[node.pane?.repo];
        if (!repo || typeof node.pane.path !== "string") return null;
        const pane = this.newPane(repo.id, node.pane.path);
        shows.push({ pane, repoId: repo.id, path: node.pane.path });
        return { kind: "pane", id: pane.id };
      }
      if (!Array.isArray(node.children)) return null;
      const children = node.children.map(load).filter((c): c is LayoutNode => c !== null);
      if (children.length === 0) return null;
      if (children.length === 1) return children[0];
      const ok = Array.isArray(node.sizes) && node.sizes.length === node.children.length;
      const sizes = ok ? node.sizes : node.children.map(() => 1);
      const total = sizes.reduce((a, b) => a + b, 0) || 1;
      return {
        kind: "split",
        dir: node.dir === "column" ? "column" : "row",
        children,
        sizes: children.map((_, i) => (ok ? sizes[i] / total : 1 / children.length)),
      };
    };
    const root = saved?.root ? load(saved.root) : null;
    if (root) {
      this.layout = root;
      // 同じ worktree を 2 つの区画に出していたときも、どちらの区画にもターミナルを開く
      for (const s of shows) this.show(s.pane, s.repoId, s.path, "ifNone");
      const ids = paneIds(root);
      this.focusPane(ids[saved?.focused ?? 0] ?? ids[0]);
    } else {
      const repo = this.list[active ?? 0] ?? this.list[0];
      if (repo) this.select(repo.id);
    }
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

  private newPane(repoId: number, path: string): Pane {
    this.panes.push({ id: nextId++, repoId, path, activeTermId: null });
    return this.panes[this.panes.length - 1];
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
    this.selectWorktree(repo.id, selected);
    this.onchange();
  }

  /** リポジトリのタブを選ぶ。どこかの区画に出していればそこに移り、なければフォーカスしている区画に出す */
  select(repoId: number) {
    const repo = this.find(repoId);
    if (!repo) return;
    const shown =
      this.panes.find((p) => p.repoId === repoId && p.path === repo.selected) ??
      this.panes.find((p) => p.repoId === repoId);
    if (shown) {
      this.focusPane(shown.id);
    } else {
      this.selectWorktree(repoId, repo.selected);
    }
    void this.refresh(repoId);
  }

  /** リポジトリを閉じる。そのリポジトリを出している区画も閉じる */
  closeRepo(repoId: number) {
    const i = this.list.findIndex((r) => r.id === repoId);
    if (i < 0) return;
    this.list.splice(i, 1);
    for (const p of this.panes.filter((p) => p.repoId === repoId)) this.removePane(p.id);
    const next = this.list[Math.min(i, this.list.length - 1)];
    if (this.panes.length === 0) {
      this.activeId = null;
      this.focusedPaneId = null;
      if (next) this.select(next.id);
    }
    this.onchange();
  }

  /**
   * worktree を選ぶ。どこかの区画に出していればそこに移り、なければフォーカスしている区画に出す。
   * 初めて選んだ worktree ではターミナルを 1 つ開く
   */
  selectWorktree(repoId: number, path: string) {
    const repo = this.find(repoId);
    if (!repo) return;
    const focused = this.focusedPane;
    if (focused && focused.repoId === repoId && focused.path === path) {
      this.focusPane(focused.id);
      return;
    }
    const shown = this.panes.find((p) => p.repoId === repoId && p.path === path);
    if (shown) {
      this.focusPane(shown.id);
      return;
    }
    let pane = focused;
    if (!pane) {
      pane = this.newPane(repoId, path);
      this.layout = { kind: "pane", id: pane.id };
    }
    this.show(pane, repoId, path, "ifNew");
    this.focusPane(pane.id);
  }

  /**
   * 区画に worktree を出す。区画にあったターミナルは裏に回し（動き続ける）、その worktree の裏にあるターミナルを引き取る。
   * 引き取るものがないとき、open が ifNew なら初めての worktree だけ、ifNone なら必ずターミナルを開く
   */
  private show(pane: Pane, repoId: number, path: string, open: "ifNew" | "ifNone") {
    for (const t of this.termsIn(pane)) t.pane = null;
    pane.repoId = repoId;
    pane.path = path;
    pane.activeTermId = null;
    const repo = this.find(repoId);
    if (!repo) return;
    const group = this.group(repo, path);
    const claimed = group?.terms.filter((t) => t.pane == null) ?? [];
    for (const t of claimed) t.pane = pane.id;
    const active = claimed.find((t) => t.id === group?.activeTermId) ?? claimed[0];
    if (active) {
      pane.activeTermId = active.id;
      active.unread = false;
    } else if (open === "ifNone" || !group) {
      this.addTerminal(pane.id);
    }
  }

  /** 区画をフォーカスする。上のタブと左の一覧はフォーカスしている区画のリポジトリを出す */
  focusPane(paneId: number | null) {
    const pane = this.pane(paneId);
    if (!pane) return;
    const repo = this.find(pane.repoId);
    const changed =
      this.focusedPaneId !== pane.id || this.activeId !== pane.repoId || (repo && repo.selected !== pane.path);
    this.focusedPaneId = pane.id;
    this.activeId = pane.repoId;
    if (repo) {
      repo.selected = pane.path;
      const group = this.group(repo, pane.path);
      if (group && pane.activeTermId != null) group.activeTermId = pane.activeTermId;
    }
    if (changed) this.onchange();
  }

  /** 左上から順に、フォーカスを delta だけ移す（端で折り返す） */
  cyclePane(delta: number) {
    const ids = paneIds(this.layout);
    if (ids.length < 2) return;
    const i = ids.indexOf(this.focusedPaneId ?? -1);
    this.focusPane(ids[(i + delta + ids.length) % ids.length]);
  }

  /** 区画にターミナルを開く（区画の worktree で） */
  addTerminal(paneId: number | null) {
    const pane = this.pane(paneId);
    const repo = pane && this.find(pane.repoId);
    if (!pane || !repo) return;
    let group = this.group(repo, pane.path);
    if (!group) {
      repo.groups.push({ path: pane.path, terms: [], activeTermId: null, seq: 0 });
      group = this.group(repo, pane.path)!;
    }
    group.seq += 1;
    const id = nextId++;
    group.terms.push({
      id,
      title: "",
      fallback: `ターミナル ${group.seq}`,
      exited: false,
      unread: false,
      status: null,
      pane: pane.id,
    });
    group.activeTermId = id;
    pane.activeTermId = id;
  }

  selectTerminal(termId: number) {
    const found = this.termById(termId);
    const pane = found && this.pane(found.term.pane);
    if (!found || !pane) return;
    pane.activeTermId = termId;
    found.group.activeTermId = termId;
    found.term.unread = false;
    this.focusPane(pane.id);
  }

  /** ターミナルを閉じる（シェルも止まる）。区画が空になり、ほかに区画があれば区画も閉じる */
  closeTerminal(termId: number) {
    const found = this.termById(termId);
    if (!found) return;
    const { group, term } = found;
    const pane = this.pane(term.pane);
    const before = pane ? this.termsIn(pane) : [];
    group.terms.splice(group.terms.indexOf(term), 1);
    if (group.activeTermId === termId) group.activeTermId = group.terms[0]?.id ?? null;
    if (!pane) return;
    if (pane.activeTermId === termId) {
      const rest = this.termsIn(pane);
      const i = before.findIndex((t) => t.id === termId);
      const next = rest[Math.min(i, rest.length - 1)];
      pane.activeTermId = next?.id ?? null;
      if (next) next.unread = false;
    }
    if (this.termsIn(pane).length === 0 && this.panes.length > 1) this.closePane(pane.id);
  }

  /** 区画を閉じる。中のターミナルは裏に回る（止めない。左の一覧から選び直せる） */
  closePane(paneId: number) {
    if (this.panes.length < 2) return;
    const ids = paneIds(this.layout);
    const i = ids.indexOf(paneId);
    this.removePane(paneId);
    if (this.focusedPaneId === paneId || this.focusedPaneId == null) {
      const rest = paneIds(this.layout);
      this.focusPane(rest[Math.max(0, Math.min(i - 1, rest.length - 1))] ?? null);
    }
    this.onchange();
  }

  private removePane(paneId: number) {
    const pane = this.pane(paneId);
    if (!pane) return;
    for (const t of this.termsIn(pane)) t.pane = null;
    this.panes.splice(this.panes.indexOf(pane), 1);
    this.layout = this.layout && removePane(this.layout, paneId);
    if (this.focusedPaneId === paneId) this.focusedPaneId = null;
  }

  /** 区画を分けて、同じ worktree のターミナルを新しく開く（VS Code の「エディターの分割」） */
  splitPane(paneId: number, side: Side) {
    const pane = this.pane(paneId);
    if (!pane || !this.layout) return;
    const created = this.newPane(pane.repoId, pane.path);
    this.layout = insertPane(this.layout, paneId, side, created.id);
    this.addTerminal(created.id);
    this.focusPane(created.id);
    this.onchange();
  }

  /** ドラッグしたものを区画に落とす。端なら区画を分け、真ん中ならその区画に出す */
  drop(paneId: number, zone: Zone, source: DragSource) {
    const target = this.pane(paneId);
    if (!target || !this.layout) return;
    if (zone === "center") {
      if (source.kind === "term") {
        const found = this.termById(source.termId);
        if (!found || found.term.pane === target.id) return this.selectTerminal(source.termId);
        if (target.repoId !== found.repo.id || target.path !== found.group.path) {
          for (const t of this.termsIn(target)) t.pane = null;
          target.repoId = found.repo.id;
          target.path = found.group.path;
        }
        this.moveTerm(found.term, target);
      } else if (target.repoId !== source.repoId || target.path !== source.path) {
        this.show(target, source.repoId, source.path, "ifNone");
      }
      this.focusPane(target.id);
    } else {
      const repoId = source.kind === "term" ? this.termById(source.termId)?.repo.id : source.repoId;
      const path = source.kind === "term" ? this.termById(source.termId)?.group.path : source.path;
      if (repoId == null || path == null) return;
      const created = this.newPane(repoId, path);
      this.layout = insertPane(this.layout, paneId, zone, created.id);
      if (source.kind === "term") {
        // 区画の最後のターミナルを自分の区画の端に落としたときは、元の区画に新しいシェルを開いて分割にする
        this.moveTerm(this.termById(source.termId)!.term, created, paneId);
      } else {
        this.show(created, repoId, path, "ifNone");
      }
      this.focusPane(created.id);
    }
    this.onchange();
  }

  /**
   * ターミナルを別の区画（同じ worktree を出している）に移す。元の区画が空になれば閉じる。
   * ただし元の区画が keep なら閉じずに新しいシェルを開く
   */
  private moveTerm(term: TermTab, to: Pane, keep: number | null = null) {
    const from = this.pane(term.pane);
    term.pane = to.id;
    to.activeTermId = term.id;
    term.unread = false;
    if (!from || from === to) return;
    if (from.activeTermId === term.id) from.activeTermId = this.termsIn(from)[0]?.id ?? null;
    if (this.termsIn(from).length > 0) return;
    if (from.id === keep) this.addTerminal(from.id);
    else this.removePane(from.id);
  }

  /** フォーカスしている区画のターミナルを delta だけ移動する（端で折り返す） */
  cycleTerminal(delta: number) {
    const pane = this.focusedPane;
    if (!pane) return;
    const terms = this.termsIn(pane);
    if (terms.length === 0) return;
    const i = terms.findIndex((t) => t.id === pane.activeTermId);
    this.selectTerminal(terms[(i + delta + terms.length) % terms.length].id);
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

  setStatus(repoId: number, path: string, termId: number, status: AgentStatus | null) {
    const t = this.findTerm(repoId, path, termId);
    if (t) t.status = status;
  }

  markExited(repoId: number, path: string, termId: number) {
    const t = this.findTerm(repoId, path, termId);
    if (t) t.exited = true;
  }

  /** 見ていないターミナルに出力があった */
  markUnread(repoId: number, path: string, termId: number) {
    const t = this.findTerm(repoId, path, termId);
    if (t && !t.unread && !this.visible(t)) t.unread = true;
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

/** ターミナルの並びの印（いちばん急ぎの状態と、見ていない出力があるか） */
export function termsMark(terms: TermTab[]): { status: AgentStatus | null; unread: boolean } {
  return { status: mostUrgent(terms.map((t) => t.status)), unread: terms.some((t) => t.unread) };
}
