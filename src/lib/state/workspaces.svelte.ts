import { limiter } from "$lib/domain/concurrency";
import { tr } from "$lib/i18n/i18n.svelte";
import type { AgentStatus } from "$lib/domain/agentStatus";
import type { SavedLayout } from "$lib/domain/layout";
import type { AppSettings, AppWorkspace, ChiefEntry, RepoEntry } from "$lib/ipc/settings";
import {
  baseName,
  termLabel,
  termsMark,
  worktreeLabel,
  type Repo,
  type Repos,
  type TermGroup,
  Pins,
  WorktreeNotes,
  type TermTab,
} from "$lib/state/repos.svelte";

/** ワークスペースの名前の候補に並べるリポジトリの数（多いときは残りを省く） */
const NAME_REPOS = 3;

/** 保存した中身（開いているリポジトリ・最後に表示していたリポジトリ・区画の並び・チーフの置き場所） */
export interface WorkspaceContent {
  repos: RepoEntry[];
  active: number | null;
  layout: SavedLayout | null;
  chief: ChiefEntry | null;
}

/** ワークスペース 1 つ（開いているリポジトリと区画の並びの組） */
export interface Workspace {
  id: number;
  /** 付けた名前。空なら、開いているリポジトリの名前から作ったものを出す */
  name: string;
  /** 開いた（ターミナルや状態を持っている）ワークスペースの Repos。まだ開いていなければ null */
  repos: Repos | null;
  /**
   * Repos を開き直し終えた。終わるまでは saved を保存する（開き直している途中の、区画の並びがまだない状態で
   * 上書きしないように）。開き直せなかったときも saved を保存し続ける
   */
  restored: boolean;
  /** 保存した中身（開く前と、開き直し終えるまで使う） */
  saved: WorkspaceContent;
}

/** ターミナルと、それがどのワークスペース・リポジトリ・worktree のものか */
export interface WorkspaceTerminal {
  workspace: Workspace;
  repo: Repo;
  group: TermGroup;
  term: TermTab;
}

/** 自動 fetch を同時に動かす数（待たせすぎず、通信や認証が重なりすぎないように） */
const FETCH_LIMIT = 3;

const EMPTY: WorkspaceContent = { repos: [], active: null, layout: null, chief: null };

/**
 * ワークスペース（仕事ごとに使うリポジトリの組）。ワークスペースごとに Repos を 1 つ持ち、切り替えると画面に出す
 * Repos を入れ替える。裏に回ったワークスペースのターミナルは動き続ける。中身を変えると、今のワークスペースに
 * そのまま保存する。まだ開いていないワークスペース（起動してから一度も切り替えていないもの）は、保存した中身だけを
 * 持っておき、切り替えたときに開き直す
 */
export class Workspaces {
  items = $state<Workspace[]>([]);
  currentId = $state(0);

  /** 既定のディストリビューション名（distro が null のリポジトリと同じものか比べるのに使う） */
  defaultDistro: string | null = null;
  /** 既定のディストリビューションのホームの絶対パス */
  defaultHome: string | null = null;
  /** WSL 側に GitKraken が入っているか */
  private gitKraken = false;
  private nextId = 1;
  /**
   * 自動 fetch している最中か、空きを待っているリポジトリ（ディストリビューションと共通の .git の組）。fetch を始めたタブのワークスペースを
   * 閉じても、終わるまで同じリポジトリを fetch し直さず、待っているものを周期ごとに重ねて並べないよう、タブとは別に持つ
   */
  // 中身を画面に出さないので、変化を追う SvelteSet にはしない
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  private readonly fetchingKeys = new Set<string>();
  /** 自動 fetch の空き。前の周期の fetch が続いていても、合わせて {@link FETCH_LIMIT} 個までにする */
  private readonly fetchSlot = limiter(FETCH_LIMIT);
  private readonly createRepos: () => Repos;

  /** worktree のメモ（ワークスペースをまたいで共通。各 Repos に渡す） */
  readonly notes = new WorktreeNotes();

  /** 左の一覧のピン留め（同じく、各 Repos に渡す） */
  readonly pins = new Pins();

  /** 設定を保存したいときに呼ばれる */
  onchange: () => void = () => {};

  /** 区画を並べる場所の大きさ（区画を足す場所を決める。各 Repos に渡す） */
  areaSize: () => { w: number; h: number } | null = () => null;

  constructor(createRepos: () => Repos) {
    this.createRepos = createRepos;
    this.notes.onchange = () => this.onchange();
    this.pins.onchange = () => this.onchange();
    const first = this.add("", EMPTY);
    this.open(first);
    first.restored = true;
    this.setCurrent(first.id);
  }

  get currentWorkspace(): Workspace {
    return this.items.find((w) => w.id === this.currentId) ?? this.items[0];
  }

  /** 今のワークスペースの Repos（今のワークスペースは必ず開いている） */
  get current(): Repos {
    const ws = this.currentWorkspace;
    return ws.repos ?? this.open(ws);
  }

  /** 開いているワークスペース（画面にターミナルなどを置くもの） */
  get opened(): (Workspace & { repos: Repos })[] {
    return this.items.filter((w): w is Workspace & { repos: Repos } => w.repos !== null);
  }

  setDefaults(distro: string | null, home: string | null) {
    this.defaultDistro = distro;
    this.defaultHome = home;
    for (const w of this.opened) {
      w.repos.defaultDistro = distro;
      w.repos.defaultHome = home;
    }
  }

  setGitKraken(available: boolean) {
    this.gitKraken = available;
    for (const w of this.opened) w.repos.hasGitKraken = available;
  }

  sameDistro(a: string | null, b: string | null): boolean {
    return (a ?? this.defaultDistro) === (b ?? this.defaultDistro);
  }

  /** 出す名前。名前を付けていなければ、開いているリポジトリの名前をつなぐ（空なら「空のワークスペース」） */
  displayName(ws: Workspace): string {
    if (ws.name.trim()) return ws.name.trim();
    const paths = ws.repos ? ws.repos.list.map((r) => r.path) : ws.saved.repos.map((r) => r.path);
    if (paths.length === 0) return tr("空のワークスペース");
    const names = paths.slice(0, NAME_REPOS).map(baseName).join(" + ");
    return paths.length > NAME_REPOS ? `${names} + …` : names;
  }

  /** ワークスペースのターミナルのうち、いちばん急ぎの状態と、見ていない出力があるか */
  mark(ws: Workspace): { status: AgentStatus | null; unread: boolean } {
    return termsMark(ws.repos?.list.flatMap((r) => r.groups.flatMap((g) => g.terms)) ?? []);
  }

  /**
   * 保存したワークスペースを開き直す。保存したものがなければ（古い設定）、repos・active・layout を 1 つ目にする。
   * 設定を読み込むまでの間に今のワークスペースで開いたもの（フォルダやターミナル）を消さないよう、今のワークスペースを
   * そのまま、最後に表示していたワークスペースとして開き直す（開き直す Repos が、開いていたものを残して並べる）。
   * ワークスペースの作成や切り替えは、呼ぶ側で、これが終わるまで止めておく
   */
  async restore(settings: AppSettings) {
    const saved: AppWorkspace[] =
      settings.workspaces.length > 0
        ? settings.workspaces
        : [{ name: "", repos: settings.repos, active: settings.active, layout: settings.layout, chief: null }];
    const requested = settings.workspaces.length > 0 ? (settings.workspace ?? 0) : 0;
    const index = Math.min(Math.max(0, requested), saved.length - 1);
    const keep = this.currentWorkspace;
    this.items = saved.map((w, i) => {
      const content = { repos: w.repos, active: w.active, layout: w.layout, chief: w.chief };
      if (i !== index) return this.add(w.name, content, false);
      keep.name = w.name;
      keep.saved = content;
      keep.restored = false;
      return keep;
    });
    this.setCurrent(keep.id);
    await this.restoreWorkspace(keep);
  }

  /** ワークスペースに切り替える。まだ開いていなければ、保存した中身を開き直す */
  async switchTo(id: number) {
    const ws = this.items.find((w) => w.id === id);
    if (!ws || ws.id === this.currentId) return;
    this.setCurrent(ws.id);
    this.onchange();
    if (!ws.repos) {
      await this.restoreWorkspace(ws).catch((e) => this.current.notifyError(tr("ワークスペースを開き直せません"), e));
      return;
    }
    // 画面に戻ったターミナルは見たものとする（区画に出したときと同じ）
    for (const t of ws.repos.list.flatMap((r) => r.groups.flatMap((g) => g.terms))) {
      if (ws.repos.visible(t)) t.unread = false;
    }
    // 裏にあった間の変化（エージェントのコミットなど）を取り直す
    const shown = ws.repos.panes.map((p) => p.repoId);
    for (const repoId of shown.filter((id, i) => shown.indexOf(id) === i)) void ws.repos.refresh(repoId);
  }

  /** 空のワークスペースを作って切り替える */
  create(): Workspace {
    const ws = this.add("", EMPTY);
    this.open(ws);
    ws.restored = true;
    void this.switchTo(ws.id);
    return ws;
  }

  /** 名前を付け直す。空にすると、開いているリポジトリの名前から作ったものに戻る */
  rename(id: number, name: string) {
    const ws = this.items.find((w) => w.id === id);
    if (!ws) return;
    ws.name = name.trim();
    this.onchange();
  }

  /**
   * ワークスペースを閉じる（一覧から消す。中のターミナルも止まる。確認は呼ぶ側で）。今のワークスペースなら、
   * 隣のワークスペースに切り替える。最後の 1 つは閉じない
   */
  remove(id: number) {
    const i = this.items.findIndex((w) => w.id === id);
    if (i < 0 || this.items.length < 2) return;
    if (this.currentId === id) void this.switchTo(this.items[i + 1 < this.items.length ? i + 1 : i - 1].id);
    // まだ開いていなくても、保存したチーフの記録を消す
    const { repos, restored, saved } = this.items[i];
    const owner = repos ?? this.createRepos();
    if (!restored && !owner.chiefs.current) owner.chiefs.previous ??= saved.chief;
    owner.endChief();
    this.items.splice(i, 1);
    this.onchange();
  }

  /** 開いているワークスペースのすべてのターミナルを、ワークスペース・リポジトリ・worktree・タブの順に並べる */
  get terminals(): WorkspaceTerminal[] {
    return this.opened.flatMap((workspace) =>
      workspace.repos.list.flatMap((repo) =>
        repo.groups.flatMap((group) => group.terms.map((term) => ({ workspace, repo, group, term }))),
      ),
    );
  }

  /**
   * 一覧に出すターミナルの名前（`リポジトリ › ブランチ › タブ`）。ほかのワークスペースのものは、ワークスペースの名前を
   * 前に付ける
   */
  terminalLabel({ workspace, repo, group, term }: WorkspaceTerminal): string {
    const where = workspace.id === this.currentId ? "" : `${this.displayName(workspace)} › `;
    return `${where}${baseName(repo.path)} › ${worktreeLabel(repo, group.path)} › ${termLabel(term)}`;
  }

  /** チーフの依頼の記録のうち、まだ書いていないものを書く（ウィンドウを閉じる前） */
  async flushChiefs() {
    await Promise.all(this.opened.map((w) => w.repos.flushChief()));
  }

  /** ターミナルの一覧でまとめるプロジェクトの見出し（ほかのワークスペースのものなら、その名前も付ける） */
  terminalProject({ workspace, repo }: WorkspaceTerminal): string {
    const where = workspace.id === this.currentId ? "" : `${this.displayName(workspace)} › `;
    return `${where}${baseName(repo.path)}`;
  }

  /** ターミナルの一覧のまとまりの中の名前（worktree とタブ） */
  terminalPlace({ repo, group, term }: WorkspaceTerminal): string {
    return `${worktreeLabel(repo, group.path)} › ${termLabel(term)}`;
  }

  /** ターミナルに移る（ほかのワークスペースのものなら、そこに切り替える） */
  jumpToTerminal(target: WorkspaceTerminal) {
    void this.switchTo(target.workspace.id);
    target.workspace.repos?.jumpToTerminal(target.term.id);
  }

  /**
   * 同じリポジトリ（ディストリビューションと共通の .git）の worktree で動いているターミナルの数（開いているすべての
   * ワークスペースの分）
   */
  runningTerminals(repo: Repo, path: string, repos: Repos): number {
    // 同じディストリビューションの同じパスなら同じ worktree。ターミナルが実際に動いているディストリビューションで数える
    // （分からなければリポジトリのもの。状態を取れなかったタブのターミナルも数える）
    const distro = repos.distroName(repo.id);
    return this.opened.reduce(
      (n, w) =>
        n +
        w.repos.list.reduce((m, r) => {
          const terms = w.repos.group(r, path)?.terms ?? [];
          const fallback = w.repos.distroName(r.id);
          return m + terms.filter((t) => !t.exited && (t.distro ?? fallback) === distro).length;
        }, 0),
      0,
    );
  }

  /** 開いているどれかのワークスペースの、保存していない変更のあるファイルのパス（distro は名前で） */
  unsavedPaths(distro: string): string[] {
    return this.opened.flatMap(({ repos }) =>
      repos.panes.flatMap((p) =>
        p.docs.flatMap((d) =>
          d.kind === "file" && d.dirty && repos.distroName(d.repoId) === distro
            ? [d.path, ...(d.real ? [d.real] : [])]
            : [],
        ),
      ),
    );
  }

  /** 対応を待っているターミナルを、ワークスペース・リポジトリ・worktree・タブの順に並べる */
  get blockedTerminals(): WorkspaceTerminal[] {
    return this.opened.flatMap((workspace) =>
      workspace.repos.blockedTerminals.map(({ repo, group, term }) => ({ workspace, repo, group, term })),
    );
  }

  /** 対応を待っているターミナルに移る（ほかのワークスペースのものなら、そこに切り替える） */
  jumpToBlockedTerminal(blocked: WorkspaceTerminal) {
    void this.switchTo(blocked.workspace.id);
    blocked.workspace.repos?.jumpToBlockedTerminal(blocked.term.id);
  }

  /** 今のターミナルの次に並ぶ対応待ちへ移る。末尾から先頭へ戻る（ほかのワークスペースのものも含める） */
  nextBlockedTerminal() {
    const blocked = this.blockedTerminals;
    if (blocked.length === 0) return;
    const pane = this.current.focusedPane;
    const current = pane?.activeDocId == null ? pane?.activeTermId : null;
    const i = blocked.findIndex(({ term }) => term.id === current);
    this.jumpToBlockedTerminal(blocked[(i + 1) % blocked.length]);
  }

  /**
   * 開いているワークスペースのリポジトリを、間隔を過ぎたものを同時に {@link FETCH_LIMIT} 個まで fetch する。同じリポジトリ（ディストリビューションと
   * 共通の .git が同じもの）を複数のワークスペースで開いていれば、まとめてから判定する: どれかで fetch している最中なら
   * （自動 fetch は、始めたタブのワークスペースを閉じていても、終わるまで）何もしない。いちばん新しい fetch から間隔を
   * 過ぎていれば 1 回だけ fetch する。結果は、終わった時点で同じリポジトリを開いているタブ（fetch の間に開いたものも）
   * のうち、記録した fetch がそれより古いものに写して状態を取り直す。間隔（分。0 以下なら自動では fetch しない）は
   * 関数でも渡せ、リポジトリごとに読み直す（ほかのリポジトリを fetch している間に設定で変えたら、残りのリポジトリから効くように）
   */
  async fetchDue(interval: number | (() => number)) {
    const minutes = typeof interval === "function" ? interval : () => interval;
    if (minutes() <= 0) return;
    const keys: string[] = [];
    for (const w of this.opened) {
      for (const repo of w.repos.list) {
        const key = this.fetchKey(repo);
        if (key === null || this.fetchingKeys.has(key)) continue;
        this.fetchingKeys.add(key);
        keys.push(key);
      }
    }
    const fetchOne = async (key: string) => {
      // 前のリポジトリを fetch している間にタブやワークスペースが閉じられるので、その都度開いているものを集め直す
      const members = this.fetchMembers(key);
      if (members.length === 0 || members.some((m) => m.repo.fetching)) return;
      const latest = members.reduce((a, b) => ((b.repo.fetchedAt ?? 0) > (a.repo.fetchedAt ?? 0) ? b : a));
      const intervalMin = minutes();
      if (intervalMin <= 0) return;
      const due = latest.repo.fetchedAt == null || Date.now() - latest.repo.fetchedAt >= intervalMin * 60_000;
      if (due) {
        await latest.repos.fetch(latest.repo.id, true);
      }
      const { fetchedAt, autoFetchBlocked, fetchError } = latest.repo;
      // PR は fetch の後から届くので、fetch とは別に、いちばん新しいものを写す（写す元のタブでは何も起きない）
      const { pullRequests, pullRequestsSeq } = [latest, ...this.fetchMembers(key)]
        .map((m) => m.repo)
        .reduce((a, b) => (b.pullRequestsSeq > a.pullRequestsSeq ? b : a));
      const from = { fetchedAt, autoFetchBlocked, fetchError, pullRequests, pullRequestsSeq };
      await Promise.all(this.fetchMembers(key).map((m) => m.repos.adoptFetch(m.repo.id, from)));
    };
    await Promise.all(
      keys.map((key) => this.fetchSlot(() => fetchOne(key)).finally(() => this.fetchingKeys.delete(key))),
    );
  }

  /** 自動 fetch でまとめる単位（ディストリビューションと共通の .git）。git のリポジトリでなければ null */
  private fetchKey(repo: Repo): string | null {
    if (repo.status?.kind !== "repo") return null;
    return `${repo.distro ?? this.defaultDistro ?? ""}\0${repo.status.common_dir}`;
  }

  /** 今開いているワークスペースのタブのうち、同じ単位のもの */
  private fetchMembers(key: string): { repos: Repos; repo: Repo }[] {
    return this.opened.flatMap((w) =>
      w.repos.list.filter((repo) => this.fetchKey(repo) === key).map((repo) => ({ repos: w.repos, repo })),
    );
  }

  /** 保存する形。今のワークスペースの中身は、ワークスペースを持たない版も読めるよう repos・active・layout にも書く */
  entries(): Pick<AppSettings, "repos" | "active" | "layout" | "workspaces" | "workspace"> {
    const workspaces = this.items.map((ws) => ({
      name: ws.name,
      ...(ws.repos && ws.restored ? { ...ws.repos.entries(), chief: ws.repos.chiefEntry() } : ws.saved),
    }));
    const i = Math.max(
      0,
      this.items.findIndex((w) => w.id === this.currentId),
    );
    const { repos, active, layout } = workspaces[i];
    return { repos, active, layout, workspaces, workspace: i };
  }

  /** 今のワークスペースを決め、ほかの Repos を裏に回す（出力を見ていないものとして扱うように） */
  private setCurrent(id: number) {
    this.currentId = id;
    for (const w of this.opened) w.repos.hidden = w.id !== id;
  }

  private add(name: string, saved: WorkspaceContent, push = true): Workspace {
    const ws: Workspace = { id: this.nextId++, name, repos: null, restored: false, saved };
    if (push) this.items.push(ws);
    // 一覧に入れたもの（$state の proxy）を返す。中身を書き換えたら画面に出し直すように
    return push ? this.items[this.items.length - 1] : ws;
  }

  /** ワークスペースの Repos を作る（中身は空） */
  private open(ws: Workspace): Repos {
    const repos = this.createRepos();
    repos.defaultDistro = this.defaultDistro;
    repos.defaultHome = this.defaultHome;
    repos.hasGitKraken = this.gitKraken;
    repos.notes = this.notes;
    repos.pins = this.pins;
    repos.areaSize = () => this.areaSize();
    // 前回の会話を続ける案内で、同じ worktree の同じ CLI をワークスペースをまたいで数える
    repos.agentCounter = (distro, path, cli) =>
      this.opened.reduce((n, w) => n + w.repos.localAgentCount(distro, path, cli), 0);
    // 別のワークスペースのチーフが、互いを知らずに同じ worktree に担当を割り当てないように
    repos.workerElsewhere = (distro, worktree) =>
      this.opened.find((w) => w.repos !== repos && w.repos.hasWorker(distro, worktree))?.name ?? null;
    repos.onchange = () => this.onchange();
    repos.hidden = ws.id !== this.currentId;
    ws.repos = repos;
    return repos;
  }

  /** 保存した中身を開き直す。開き直せなければ投げる（そのワークスペースは保存した中身を保存し続ける） */
  private async restoreWorkspace(ws: Workspace) {
    const repos = ws.repos ?? this.open(ws);
    await repos.restore(ws.saved.repos, ws.saved.active, ws.saved.layout);
    repos.restoreChief(ws.saved.chief);
    ws.restored = true;
    this.onchange();
  }
}
