import { tr } from "$lib/i18n/i18n.svelte";
import type { LayoutNode, PaneSize } from "$lib/domain/layout";
import type { HeadRef } from "$lib/domain/changes";
import type { TermTab, DocTab, Pane, TermGroup, Repo, Notice, AgentNote } from "./types";
import { errorLine } from "./labels";
import { WorktreeNotes, type NoteRepo } from "./notes.svelte";
import { Pins, type PinKind } from "./pins.svelte";
import { Reviews } from "./reviews.svelte";
import { Chiefs } from "./chiefs.svelte";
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

  /** 区画。1 つの区画に 1 つの worktree のターミナルを出す */
  panes = $state<Pane[]>([]);

  layout = $state<LayoutNode | null>(null);

  focusedPaneId = $state<number | null>(null);

  /** 最大化している区画（ほかの区画は隠す）。していなければ null。保存しない */
  maximized = $state<number | null>(null);

  /**
   * 区画を並べる場所の大きさ（px）。区画の大きさは、これと並びから求める（区画を足す場所を決めるのに使う）。
   * 分からなければ null
   */
  areaSize: () => PaneSize | null = () => null;

  notice = $state<Notice | null>(null);

  /**
   * 裏のワークスペースの Repos（何も画面に出していない）。区画に出しているターミナルも見えていないものとして扱い、
   * 出力があれば「新しい出力」の印を付ける
   */
  hidden = $state(false);

  /** worktree のメモ（ワークスペースをまたいで共通のものを Workspaces が入れる） */
  notes = new WorktreeNotes();

  /** 左の一覧のピン留め（メモと同じく、ワークスペースをまたいで共通のものを Workspaces が入れる） */
  pins = new Pins();

  /** ためた指示と、見終わったファイルの印（worktree ごと。保存しない） */
  readonly reviews = new Reviews();

  /** チーフと、頼んだ依頼（リポジトリごと。保存しない） */
  readonly chiefs = new Chiefs();

  /**
   * アプリのエディタでファイルを保存した回数。変更の一覧・ファイルの木の印・差分は、これが増えたら定期的な取り直しを
   * 待たずに読み直す
   */
  savedTick = $state(0);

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
    // 最大化している間は、ほかの区画は画面に出していない
    if (pane == null || (this.maximized !== null && this.maximized !== pane.id)) return false;
    return pane.activeDocId == null && pane.activeTermId === t.id;
  }

  /**
   * メモを結び付けるリポジトリ。git のリポジトリでない・既定のディストリビューションの名前が分からない（起動時に WSL の
   * 問い合わせが失敗した）ときは null（空の名前で保存すると、名前で開いた同じリポジトリと結び付かないため）
   */
  noteRepo(repo: Pick<Repo, "distro" | "status">): NoteRepo | null {
    if (repo.status?.kind !== "repo") return null;
    // 状態を取ったディストリビューション（既定のものを名前で指さずに開いたときも、実際に使ったもの）。アプリを開いたまま
    // 既定を変えても、別のディストリビューションのメモと取り違えないように
    const distro = repo.status.distro || repo.distro || this.defaultDistro;
    return distro ? { distro, commonDir: repo.status.common_dir } : null;
  }

  /** ピン留めした worktree のパス・branch の名前（ピン留めした順） */
  pinnedNames(repo: Repo, kind: PinKind): string[] {
    return this.pins.names(this.noteRepo(repo), kind);
  }

  /** worktree のメモ（なければ空） */
  noteOf(repo: Repo, path: string): string {
    return this.notes.get(this.noteRepo(repo), path);
  }

  /**
   * worktree のメモを書く（空なら消す）。最後に取り直した一覧にない worktree には書かない（書いている間に消えた worktree
   * のメモを残さないように）。expected は書き始めたときのリポジトリ（ディストリビューションと共通の .git）で、書いている
   * 間に変わっていたら書かない（WSL の既定を切り替えたときに、別のディストリビューションのメモを上書きしないように）。
   * 書けたら true
   */
  setNote(repoId: number, path: string, text: string, expected: NoteRepo | null = null): boolean {
    const repo = this.find(repoId);
    const key = repo && this.noteRepo(repo);
    if (key && expected && (key.distro !== expected.distro || key.commonDir !== expected.commonDir)) {
      this.notify(tr("書いている間にリポジトリの状態が変わったので、メモを保存しませんでした"), true);
      return false;
    }
    // 一覧はどのワークスペースで取り直したものでもよいので、メモの側が最後に受け取った一覧で確かめる
    if (!key || !this.notes.isListed(key, path)) {
      this.notify(tr("worktree が一覧にないので、メモを保存できません: {0}", path), true);
      return false;
    }
    this.notes.set(key, path, text);
    return true;
  }

  /**
   * 依頼のメモに頼んだ順の番号を付け、その worktree のいちばん新しい依頼として覚える（番号はメモと同じく、ワークスペースを
   * またいで共通。別のワークスペースから同じ worktree に頼んだものとも比べる）。リポジトリが分からなければ付けない
   */
  protected numberNote(repoId: number, note: AgentNote): AgentNote {
    const repo = this.find(repoId);
    const key = repo && this.noteRepo(repo);
    return key ? { ...note, seq: this.notes.request(key, note.path) } : note;
  }

  /**
   * エージェントを起動したターミナルが開いたら、メモを書く。CLI が開いたディストリビューション（distro）が、状態を取った
   * ものと違えば書かない（共通の .git は状態を取ったディストリビューションのものなので、組み合わせると別のリポジトリを
   * 指してしまう。分からないときも書かない）。依頼の要約は、メモが空で、最後に取り直した一覧にある worktree にだけ書く
   */
  protected writeAgentNote(repo: Repo, note: AgentNote, distro: string | null) {
    const key = this.noteRepo(repo);
    // CLI が動くディストリビューションが分からないときも書かない。同じ worktree に後から頼んだものがあれば、前の依頼は書かない
    if (!key || distro === null || distro !== key.distro) return;
    if (note.seq === undefined || !this.notes.isLatestRequest(key, note.path, note.seq)) return;
    if (note.mode === "pending") this.notes.set(key, note.path, note.text, true);
    else if (this.notes.isListed(key, note.path)) this.notes.setIfEmpty(key, note.path, note.text);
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
   * ファイルのパスで決める。git の worktree の外なら、区画がファイルと同じリポジトリのものなら区画の worktree、
   * 違えばファイルのリポジトリの場所（タブを別のリポジトリやディストリビューションの区画へ動かしたときに、ファイルの
   * ディストリビューションと区画のパスを組み合わせて、別の場所に送らないように）
   */
  fileWorktree(d: DocTab, p: Pane): string {
    const inside = this.worktreeOf(d.repoId, d.path);
    if (inside !== null) return inside;
    return p.repoId === d.repoId ? p.path : (this.find(d.repoId)?.path ?? p.path);
  }

  /**
   * ファイルのある git の worktree のパス（worktree の中に別の worktree があれば、深いほう。最初のコミットの前で HEAD が
   * なくても見る）。リポジトリのどの worktree の中でもなければ null
   */
  worktreeOf(repoId: number, path: string): string | null {
    const repo = this.find(repoId);
    if (repo?.status?.kind !== "repo") return null;
    let found: string | null = null;
    for (const w of repo.status.worktrees) {
      const base = w.path.replace(/\/+$/, "");
      if (w.bare || !path.startsWith(base + "/")) continue;
      if (found === null || base.length > found.length) found = base;
    }
    return found;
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
      pullRequests: [],
      pullRequestsSeq: 0,
      worktreeOrder: null,
      busy: "",
      busyPath: null,
      results: [],
      selected,
      groups: [],
    };
  }

  protected newPane(repoId: number, path: string): Pane {
    // 区画を足したら、最大化をやめて元の並びに戻す（足した区画が見えるように）
    this.restoreLayout();
    this.panes.push({ id: newId(), repoId, path, activeTermId: null, docs: [], activeDocId: null, fileFind: null });
    return this.panes[this.panes.length - 1];
  }

  /** 最大化をやめて元の並びに戻す。また見えるようになったターミナルは、見たものとする */
  protected restoreLayout() {
    if (this.maximized === null) return;
    this.maximized = null;
    for (const t of this.list.flatMap((r) => r.groups.flatMap((g) => g.terms))) {
      if (t.unread && this.visible(t)) t.unread = false;
    }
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
