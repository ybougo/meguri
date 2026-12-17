import { tr } from "$lib/i18n/i18n.svelte";
import type { LayoutNode } from "$lib/domain/layout";
import type { HeadRef } from "$lib/domain/changes";
import type { TermTab, DocTab, Pane, TermGroup, Repo, Notice } from "./types";
import { errorLine } from "./labels";
import { newId } from "./ids";
import type { WorkspaceBackend } from "./backend";

/** リポジトリ・区画・ターミナル・タブの状態と、それを読むだけの問い合わせ。知らせ（ステータスバー）もここに置く */
export abstract class WorkspaceBase {
  /** バックエンドの操作（テストでは差し替える） */
  protected readonly backend: WorkspaceBackend;

  constructor(backend: WorkspaceBackend) {
    this.backend = backend;
  }

  list = $state<Repo[]>([]);

  /** フォーカスしている区画のリポジトリ */
  activeId = $state<number | null>(null);

  /** 区画（VS Code のエディタグループ）。1 つの区画に 1 つの worktree のターミナルを出す */
  panes = $state<Pane[]>([]);

  layout = $state<LayoutNode | null>(null);

  focusedPaneId = $state<number | null>(null);

  notice = $state<Notice | null>(null);

  /**
   * 裏のワークスペースの Repos（何も画面に出していない）。区画に出しているターミナルも見えていないものとして扱い、
   * 出力があれば「新しい出力」の印を付ける
   */
  hidden = $state(false);

  /** WSL 側に GitKraken が入っているか（入っていなければメニューに出さない） */
  hasGitKraken = $state(false);

  protected noticeTimer: ReturnType<typeof setTimeout> | undefined;

  /** 既定のディストリビューション名（distro が null のリポジトリと同じものか比べるのに使う） */
  defaultDistro: string | null = null;

  /** 既定のディストリビューションのホームの絶対パス（`~` の代わりに使う。ファイルの一覧は `~` を読めない） */
  defaultHome: string | null = null;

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

  visible(t: TermTab): boolean {
    if (this.hidden) return false;
    const pane = this.pane(t.pane);
    return pane != null && pane.activeDocId == null && pane.activeTermId === t.id;
  }

  /** UNC でファイルを読むときのディストリビューション名（既定なら既定の名前） */
  distroName(repoId: number): string {
    return this.find(repoId)?.distro ?? this.defaultDistro ?? "";
  }

  /** ファイルのある git の worktree と HEAD（worktree の中に別の worktree があれば、深いほう）。git の外なら null */
  headOf(repoId: number, path: string): HeadRef | null {
    const repo = this.find(repoId);
    if (repo?.status?.kind !== "repo") return null;
    let found: HeadRef | null = null;
    for (const w of repo.status.worktrees) {
      const base = w.path.replace(/\/+$/, "");
      if (w.bare || !w.head || !path.startsWith(base + "/")) continue;
      if (found && found.worktree.length >= base.length) continue;
      found = { gitDistro: repo.distro, worktree: base, path: path.slice(base.length + 1), commit: w.head };
    }
    return found;
  }

  /** worktree の HEAD のコミット（git でない・見つからないときは null） */
  headCommitOf(repoId: number, worktree: string): string | null {
    const repo = this.find(repoId);
    if (repo?.status?.kind !== "repo") return null;
    return repo.status.worktrees.find((w) => w.path === worktree)?.head ?? null;
  }

  /**
   * ファイルのある worktree（指示の送り先）。区画の worktree を切り替えてもファイルのタブは残るので、区画の worktree ではなく
   * ファイルのパスで決める。git の worktree の外なら区画の worktree
   */
  fileWorktree(d: DocTab, p: Pane): string {
    return this.headOf(d.repoId, d.path)?.worktree ?? p.path;
  }

  /** 画面に出しているファイル・差分のタブ */
  activeDoc(pane: Pane | null): DocTab | null {
    return pane?.docs.find((d) => d.id === pane.activeDocId) ?? null;
  }

  protected findDoc(docId: number): { pane: Pane; doc: DocTab } | undefined {
    for (const pane of this.panes) {
      const doc = pane.docs.find((d) => d.id === docId);
      if (doc) return { pane, doc };
    }
    return undefined;
  }

  protected isEmpty(pane: Pane): boolean {
    return this.termsIn(pane).length === 0 && pane.docs.length === 0;
  }

  dirtyDocs(paneId: number): DocTab[] {
    return this.pane(paneId)?.docs.filter((d) => d.dirty) ?? [];
  }

  /** worktree をどこかの区画に出しているか */
  isShown(repoId: number, path: string): boolean {
    return this.panes.some((p) => p.repoId === repoId && p.path === path);
  }

  protected findTerm(repoId: number, path: string, termId: number): TermTab | undefined {
    const repo = this.find(repoId);
    return repo ? this.group(repo, path)?.terms.find((t) => t.id === termId) : undefined;
  }

  protected termById(termId: number): { repo: Repo; group: TermGroup; term: TermTab } | undefined {
    for (const repo of this.list) {
      for (const group of repo.groups) {
        const term = group.terms.find((t) => t.id === termId);
        if (term) return { repo, group, term };
      }
    }
    return undefined;
  }

  sameDistro(a: string | null, b: string | null): boolean {
    return (a ?? this.defaultDistro) === (b ?? this.defaultDistro);
  }

  /**
   * リポジトリを閉じると一緒に閉じるファイル・差分のタブ。そのリポジトリのタブ（区画の worktree を切り替えても残るので、
   * ほかのリポジトリの区画にもある）と、そのリポジトリを出している区画にあるほかのリポジトリのタブ（区画ごと閉じるため）
   */
  docsClosedWith(repoId: number): DocTab[] {
    return this.panes.flatMap((p) => (p.repoId === repoId ? p.docs : p.docs.filter((d) => d.repoId === repoId)));
  }

  protected newRepo(distro: string | null, path: string, selected: string): Repo {
    return {
      id: newId(),
      distro,
      path,
      status: null,
      enclosingRepo: null,
      error: "",
      fetchError: "",
      autoFetchBlocked: false,
      fetchedAt: null,
      fetching: false,
      worktreeOrder: null,
      busy: "",
      selected,
      groups: [],
    };
  }

  protected newPane(repoId: number, path: string): Pane {
    this.panes.push({ id: newId(), repoId, path, activeTermId: null, docs: [], activeDocId: null, fileFind: null });
    return this.panes[this.panes.length - 1];
  }

  /** ステータスバーに知らせを出す。エラーでなければしばらくして消す */
  notify(text: string, error = false, detail = text) {
    this.notice = { text, error, detail };
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => (this.notice = null), error ? 20_000 : 6_000);
  }

  /** 失敗を知らせる。バーには理由の 1 行を出し、全文はマウスを乗せたときに出す */
  notifyError(prefix: string, e: unknown) {
    this.notify(`${prefix}: ${errorLine(e)}`, true, String(e));
  }

  /** エクスプローラーで開く（フォルダ）・表示する（ファイルを選んだ状態にする） */
  reveal(repoId: number, path: string, select: boolean) {
    this.backend
      .revealInExplorer(this.distroName(repoId), path, select)
      .catch((e) => this.notifyError(tr("エクスプローラーで開けません"), e));
  }

  async copy(text: string, what: string) {
    try {
      await this.backend.writeText(text);
      this.notify(tr("{0}をコピーしました: {1}", what, text));
    } catch (e) {
      this.notifyError(tr("コピーできません"), e);
    }
  }
}
