import { tr } from "./i18n.svelte";
import { mostUrgent, type AgentStatus } from "./agentStatus";
import { gitDiscard, revealInExplorer, type Change } from "./files";
import { writeText } from "./clipboard";
import { alertUnseen } from "./attention";
import type { DragSource } from "./drag.svelte";
import type { Location } from "./folders";
import {
  openInGitKraken,
  repoFetch,
  repoOp,
  repoStatus,
  type GitOp,
  type RepoStatus,
  type Stash,
  type Worktree,
} from "./git";
import {
  appendRight,
  insertPane,
  paneIds,
  removePane,
  type LayoutNode,
  type SavedDoc,
  type SavedLayout,
  type SavedNode,
  type SavedPane,
  type Side,
  type Zone,
} from "./layout";
import type { RepoEntry } from "./settings";
import { AGENT_NAMES, agentCommand, conflictPrompt, type AgentCli } from "./agent";
import { coalesce } from "./poll.svelte";

/** エージェントの CLI を起動するコマンド（プリセット・conflict の解決の依頼） */
const AGENT_COMMAND = /^(claude|codex|copilot)(\s|$)/;

/** 見ていないときに知らせる状態（こちらが何かするのを待っている・終わった） */
const ALERT_STATES = new Set<AgentStatus["state"]>(["blocked", "error", "done"]);

/** worktree の中の 1 つのターミナル */
export interface TermTab {
  id: number;
  /** シェルが設定したタイトル（OSC 0/2）。未設定なら空 */
  title: string;
  /** プリセットから開いたタブに出す名前 */
  presetName: string | null;
  /** 既定の名前（ターミナル 1、2…） */
  sequence: number;
  exited: boolean;
  /** 見ていない間に出力があった */
  unread: boolean;
  /** 中のプログラムが知らせた状態（OSC 7501）。知らせがなければ null */
  status: AgentStatus | null;
  /** 出している区画。どの区画にもなければ null（裏で動き続けている） */
  pane: number | null;
  /** 表に出ているターミナルにもキー入力を戻せるよう、対応待ちに移るたびに更新する */
  focusRequest: number;
  /** 起動時に実行するコマンド。なければ null */
  command: string | null;
  /**
   * エージェントが動いているとみなす（状態を知らせてきた、またはエージェントの CLI を起動するコマンドで開いた）。
   * シェルが終わったら外す。シェルに戻っただけでは分からないので、送り先を選ぶときの目安にだけ使う
   */
  agent: boolean;
  /** 入力欄に貼る文（差分からエージェントへの指示）。貼ったら null に戻す */
  paste: { id: number; text: string } | null;
}

/** 区画のファイル・差分のタブ */
export type DocTab =
  | {
      id: number;
      kind: "file";
      repoId: number;
      /** WSL の絶対パス */
      path: string;
      /** 開いたときに移る行（1 から） */
      line: number | null;
      /** 保存していない変更がある */
      dirty: boolean;
      /** 仮のタブ（一覧で 1 回クリックして開いた。次に開いたもので入れ替わる） */
      preview: boolean;
    }
  | {
      id: number;
      kind: "diff";
      repoId: number;
      /** 差分を取る worktree */
      worktree: string;
      /** リポジトリのルートからのパス */
      path: string;
      /** 名前を変えたときの元のパス */
      orig: string | null;
      /** 変更の種類（M・A・D・R・U・C） */
      status: Change["kind"];
      dirty: false;
      preview: boolean;
    };

/** 区画（VS Code のエディタグループ）。1 つの worktree のターミナルと、開いたファイル・差分を出す */
export interface Pane {
  id: number;
  repoId: number;
  /** 出している worktree のパス */
  path: string;
  /** 選んでいるターミナル（ファイルのタブを出している間も覚えておく） */
  activeTermId: number | null;
  /** ファイル・差分のタブ（worktree を切り替えても残す） */
  docs: DocTab[];
  /** 画面に出しているファイル・差分のタブ。null ならターミナルを出す */
  activeDocId: number | null;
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
  /** 実行中の操作（pull など）。なければ空 */
  busy: string;
  /** 選んでいる worktree のパス */
  selected: string;
  groups: TermGroup[];
}

/** ステータスバーに出す知らせ */
export interface Notice {
  text: string;
  error: boolean;
  /** マウスを乗せたときに出す全文 */
  detail: string;
}

/** 左の一覧（worktree モード）の 1 項目 */
export interface WorktreeItem {
  path: string;
  /** git の情報。git でないフォルダなら null */
  wt: Worktree | null;
  /** 一覧から消えたが、ターミナルが残っている */
  missing: boolean;
}

let nextId = 1;

function fileDoc(repoId: number, path: string, line: number | null, preview: boolean): DocTab {
  return { id: nextId++, kind: "file", repoId, path, line, dirty: false, preview };
}

function diffDoc(
  repoId: number,
  worktree: string,
  change: Pick<Change, "path" | "orig" | "kind">,
  preview: boolean,
): DocTab {
  const { path, orig, kind: status } = change;
  return { id: nextId++, kind: "diff", repoId, worktree, path, orig, status, dirty: false, preview };
}

/** リポジトリごとの、最後に入れ替えた状態の JSON（画面の描き直しには使わない） */
const statusJson = new WeakMap<Repo, string>();

/** リポジトリ（ID）ごとの状態の取り直し（画面の描き直しには使わない） */
// eslint-disable-next-line svelte/prefer-svelte-reactivity
const refreshers = new Map<number, () => Promise<void>>();

export function baseName(path: string): string {
  if (path === "~" || path === "/") return path;
  return path.replace(/\/+$/, "").split("/").pop() || path;
}

export function termLabel(t: TermTab): string {
  return t.presetName ?? (t.title || tr("ターミナル {0}", t.sequence));
}

/** ブランチ名。detached なら短いハッシュ */
export function shortRef(w: Worktree | null | undefined): string | null {
  return w?.branch ?? w?.head?.slice(0, 7) ?? null;
}

export function worktreeLabel(repo: Repo, path: string): string {
  const worktree = repo.status?.kind === "repo" ? repo.status.worktrees.find((w) => w.path === path) : null;
  return shortRef(worktree) ?? baseName(path);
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

  /** 対応を待っているターミナルをリポジトリ・worktree・タブの順に並べる */
  get blockedTerminals() {
    return this.list.flatMap((repo) =>
      repo.groups.flatMap((group) =>
        group.terms
          .filter((term) => !term.exited && term.status?.state === "blocked")
          .map((term) => ({ repo, group, term })),
      ),
    );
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
    const pane = this.pane(t.pane);
    return pane != null && pane.activeDocId == null && pane.activeTermId === t.id;
  }

  /** UNC でファイルを読むときのディストリビューション名（既定なら既定の名前） */
  distroName(repoId: number): string {
    return this.find(repoId)?.distro ?? this.defaultDistro ?? "";
  }

  /** 画面に出しているファイル・差分のタブ */
  activeDoc(pane: Pane | null): DocTab | null {
    return pane?.docs.find((d) => d.id === pane.activeDocId) ?? null;
  }

  private findDoc(docId: number): { pane: Pane; doc: DocTab } | undefined {
    for (const pane of this.panes) {
      const doc = pane.docs.find((d) => d.id === docId);
      if (doc) return { pane, doc };
    }
    return undefined;
  }

  /**
   * フォーカスしている区画でファイルを開く（開いていればそのタブに移り、行に移る）。
   * preview なら仮のタブで開き、区画の仮のタブ（保存していない変更のないもの）と入れ替える（VS Code と同じ）
   */
  openFile(path: string, line: number | null = null, preview = false) {
    const pane = this.docTarget();
    if (!pane) return;
    const doc = pane.docs.find((d) => d.kind === "file" && d.path === path);
    if (doc?.kind === "file") {
      doc.line = line;
      if (!preview) doc.preview = false;
      this.showDoc(pane, doc);
    } else {
      this.addDoc(pane, fileDoc(pane.repoId, path, line, preview));
    }
  }

  /** フォーカスしている区画で、worktree の変更の差分を開く。preview は openFile と同じ */
  openDiff(worktree: string, change: Change, preview = false) {
    const pane = this.docTarget();
    if (!pane) return;
    const doc = pane.docs.find((d) => d.kind === "diff" && d.worktree === worktree && d.path === change.path);
    if (doc?.kind === "diff") {
      doc.status = change.kind;
      doc.orig = change.orig;
      if (!preview) doc.preview = false;
      this.showDoc(pane, doc);
    } else {
      this.addDoc(pane, diffDoc(pane.repoId, worktree, change, preview));
    }
  }

  /**
   * ファイル・差分を開く区画を選ぶ（上をエディタ、下をターミナルとして使えるように）。
   *
   * 1. フォーカスしている区画にファイル・差分のタブがあれば（エディタの区画）、そこ
   * 2. ターミナルだけの区画なら、同じ worktree を出しているエディタの区画
   * 3. なければ、その区画の上にエディタの区画を作る（ターミナルは開かない）
   */
  private docTarget(): Pane | null {
    const focused = this.focusedPane;
    if (!focused) return null;
    if (focused.docs.length > 0 || this.termsIn(focused).length === 0 || !this.layout) return focused;
    const editor = this.panes.find(
      (p) => p !== focused && p.docs.length > 0 && p.repoId === focused.repoId && p.path === focused.path,
    );
    if (editor) return editor;
    const created = this.newPane(focused.repoId, focused.path);
    this.layout = insertPane(this.layout, focused.id, "top", created.id);
    return created;
  }

  /** 仮のタブなら、区画の仮のタブ（保存していない変更のないもの）と同じ場所で入れ替える */
  private addDoc(pane: Pane, doc: DocTab) {
    const i = doc.preview ? pane.docs.findIndex((d) => d.preview && !d.dirty) : -1;
    if (i >= 0) pane.docs[i] = doc;
    else pane.docs.push(doc);
    this.showDoc(pane, doc);
  }

  /**
   * ファイルのタブを、同じ場所で差分のタブに入れ替える（開こうとしたファイルを消していた・名前を変えていたとき）。
   * 区画に同じ差分のタブがあれば、ファイルのタブを閉じてそちらに移る
   */
  replaceWithDiff(docId: number, worktree: string, change: Change) {
    const found = this.findDoc(docId);
    if (!found || found.doc.kind !== "file") return;
    const { pane, doc } = found;
    const same = pane.docs.find((d) => d.kind === "diff" && d.worktree === worktree && d.path === change.path);
    if (same) {
      this.closeDoc(docId);
      this.showDoc(pane, same);
      return;
    }
    const diff = diffDoc(doc.repoId, worktree, change, doc.preview);
    pane.docs[pane.docs.indexOf(doc)] = diff;
    if (pane.activeDocId === docId) pane.activeDocId = diff.id;
    this.onchange();
  }

  private showDoc(pane: Pane, doc: DocTab) {
    pane.activeDocId = doc.id;
    this.focusPane(pane.id);
    this.onchange();
  }

  /**
   * 変更を破棄して HEAD のときに戻す（確認は呼ぶ側で）。その変更の差分のタブは閉じる。
   * 成功したら null、失敗したら理由の 1 行
   */
  async discard(repoId: number, worktree: string, change: Change): Promise<string | null> {
    try {
      await gitDiscard(this.find(repoId)?.distro ?? null, worktree, change);
      this.notify(`${change.kind === "U" ? tr("削除しました") : tr("変更を破棄しました")}: ${change.path}`);
      for (const pane of [...this.panes]) {
        for (const d of [...pane.docs]) {
          if (d.kind === "diff" && d.worktree === worktree && d.path === change.path) this.closeDoc(d.id);
        }
      }
      void this.refresh(repoId);
      return null;
    } catch (e) {
      this.notifyError(tr("破棄できません"), e);
      return tr("破棄できません: {0}", errorLine(e));
    }
  }

  /** 仮のタブを確定する（タブのダブルクリック・一覧のダブルクリック・編集したとき） */
  pinDoc(docId: number) {
    const found = this.findDoc(docId);
    if (found) found.doc.preview = false;
  }

  selectDoc(docId: number) {
    const found = this.findDoc(docId);
    if (!found) return;
    this.showDoc(found.pane, found.doc);
  }

  /** 編集したら仮のタブは確定する */
  setDocDirty(docId: number, dirty: boolean) {
    const found = this.findDoc(docId);
    if (found?.doc.kind !== "file") return;
    found.doc.dirty = dirty;
    if (dirty) found.doc.preview = false;
  }

  /** ファイル・差分のタブを閉じる（保存していない変更の確認は呼ぶ側で）。区画が空になれば閉じる */
  closeDoc(docId: number) {
    const found = this.findDoc(docId);
    if (!found) return;
    const { pane, doc } = found;
    const i = pane.docs.indexOf(doc);
    pane.docs.splice(i, 1);
    if (pane.activeDocId === docId) {
      pane.activeDocId = pane.docs[Math.min(i, pane.docs.length - 1)]?.id ?? null;
    }
    if (this.isEmpty(pane) && this.panes.length > 1) this.closePane(pane.id);
    this.onchange();
  }

  private isEmpty(pane: Pane): boolean {
    return this.termsIn(pane).length === 0 && pane.docs.length === 0;
  }

  dirtyDocs(paneId: number): DocTab[] {
    return this.pane(paneId)?.docs.filter((d) => d.dirty) ?? [];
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

  sameDistro(a: string | null, b: string | null): boolean {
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
        if (!p || repo < 0) return null;
        const docs: SavedDoc[] = p.docs.map((d) =>
          d.kind === "file"
            ? { kind: "file", path: d.path }
            : { kind: "diff", worktree: d.worktree, path: d.path, orig: d.orig, status: d.status },
        );
        const active = p.docs.findIndex((d) => d.id === p.activeDocId);
        return {
          pane: {
            repo,
            path: p.path,
            terms: this.termsIn(p).filter((t) => !t.exited).length,
            docs,
            activeDoc: active >= 0 ? active : null,
          },
        };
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

    const shows: { pane: Pane; saved: SavedPane }[] = [];
    const load = (node: SavedNode): LayoutNode | null => {
      if ("pane" in node) {
        const repo = this.list[node.pane?.repo];
        if (!repo || typeof node.pane.path !== "string") return null;
        const pane = this.newPane(repo.id, node.pane.path);
        shows.push({ pane, saved: node.pane });
        return { kind: "pane", id: pane.id };
      }
      if (!Array.isArray(node.children)) return null;
      const ok =
        Array.isArray(node.sizes) &&
        node.sizes.length === node.children.length &&
        node.sizes.every((s) => typeof s === "number" && s > 0);
      // 開き直せなかった子（閉じたリポジトリの区画など）を除くときは、大きさも同じ子の分を除いてから割合にする
      const kept: { child: LayoutNode; size: number }[] = [];
      node.children.forEach((c, i) => {
        const child = load(c);
        if (child) kept.push({ child, size: ok ? node.sizes[i] : 1 });
      });
      if (kept.length === 0) return null;
      if (kept.length === 1) return kept[0].child;
      const total = kept.reduce((a, k) => a + k.size, 0);
      return {
        kind: "split",
        dir: node.dir === "column" ? "column" : "row",
        children: kept.map((k) => k.child),
        sizes: kept.map((k) => k.size / total),
      };
    };
    const root = saved?.root ? load(saved.root) : null;
    if (root) {
      this.layout = root;
      for (const { pane, saved: sp } of shows) this.restorePane(pane, sp);
      const ids = paneIds(root);
      this.focusPane(ids[saved?.focused ?? 0] ?? ids[0]);
    } else {
      const repo = this.list[active ?? 0] ?? this.list[0];
      if (repo) this.select(repo.id);
    }
  }

  /**
   * 保存した区画の中身を戻す。ターミナルは保存したときの数だけ開き直し（なかった区画には開かない）、
   * ファイル・差分のタブを開き直す（保存していなかった変更は戻らない）
   */
  private restorePane(pane: Pane, saved: SavedPane) {
    const docs = Array.isArray(saved.docs) ? saved.docs : [];
    const terms = typeof saved.terms === "number" ? Math.min(Math.max(0, saved.terms), 8) : 0;
    this.show(pane, pane.repoId, saved.path, "never");
    // 古い設定（ターミナルの数がない）や、空になってしまう区画には 1 つ開く
    const open = Math.max(terms, docs.length === 0 ? 1 : 0);
    for (let i = this.termsIn(pane).length; i < open; i++) this.addTerminal(pane.id);
    for (const d of docs) {
      if (d?.kind === "file" && typeof d.path === "string") {
        pane.docs.push(fileDoc(pane.repoId, d.path, null, false));
      } else if (d?.kind === "diff" && typeof d.path === "string" && typeof d.worktree === "string") {
        const kind = (["M", "A", "D", "R", "U", "C"] as const).find((k) => k === d.status) ?? "M";
        const orig = typeof d.orig === "string" ? d.orig : null;
        pane.docs.push(diffDoc(pane.repoId, d.worktree, { path: d.path, orig, kind }, false));
      }
    }
    const active = typeof saved.activeDoc === "number" ? pane.docs[saved.activeDoc] : undefined;
    pane.activeDocId = active?.id ?? (this.termsIn(pane).length === 0 ? (pane.docs[0]?.id ?? null) : null);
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
      busy: "",
      selected,
      groups: [],
    };
  }

  private newPane(repoId: number, path: string): Pane {
    this.panes.push({ id: nextId++, repoId, path, activeTermId: null, docs: [], activeDocId: null });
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
    if (status?.kind === "no_dir") throw new Error(tr("フォルダが見つかりません: {0}", loc.path));

    if (status?.kind === "repo") {
      const common = status.common_dir;
      const same = this.list.find(
        (r) => r.status?.kind === "repo" && r.status.common_dir === common && this.sameDistro(r.distro, loc.distro),
      );
      if (same) {
        this.setRepoStatus(same, status);
        this.selectWorktree(same.id, status.toplevel);
        return;
      }
    }

    const main = status?.kind === "repo" ? status.worktrees.find((w) => w.is_main) : undefined;
    const path = main?.path ?? (status?.kind === "repo" ? status.toplevel : loc.path);
    const selected = status?.kind === "repo" ? status.toplevel : loc.path;
    const repo = this.newRepo(loc.distro, path, selected);
    repo.error = error;
    this.list.push(repo);
    this.setRepoStatus(this.list[this.list.length - 1], status);
    this.select(repo.id);
    this.onchange();
  }

  /**
   * リポジトリのタブを選ぶ。どこかの区画に出していればそこに移る。出していなければ、ほかの区画の中身は入れ替えずに
   * 並びの右端に区画を足し、選んでいる worktree を出す（裏にあるターミナルを引き取り、なければ開く）
   */
  select(repoId: number) {
    const repo = this.find(repoId);
    if (!repo) return;
    const shown =
      this.panes.find((p) => p.repoId === repoId && p.path === repo.selected) ??
      this.panes.find((p) => p.repoId === repoId);
    if (shown) {
      this.focusPane(shown.id);
    } else if (!this.layout) {
      this.selectWorktree(repoId, repo.selected);
    } else {
      const created = this.newPane(repoId, repo.selected);
      this.layout = appendRight(this.layout, created.id);
      this.show(created, repoId, repo.selected, "ifNone");
      this.focusPane(created.id);
      this.onchange();
    }
    void this.refresh(repoId);
  }

  /** リポジトリのタブを並べ替える。index は動かす前の並びで、その位置の前に入れる（タブの数なら末尾） */
  moveRepo(repoId: number, index: number) {
    const from = this.list.findIndex((r) => r.id === repoId);
    if (from < 0) return;
    const to = from < index ? index - 1 : index;
    if (to === from) return;
    const [repo] = this.list.splice(from, 1);
    this.list.splice(Math.max(0, Math.min(to, this.list.length)), 0, repo);
    this.onchange();
  }

  /** リポジトリのファイル・差分のタブ（区画の worktree を切り替えても残るので、ほかのリポジトリの区画にもある） */
  docsOf(repoId: number): DocTab[] {
    return this.panes.flatMap((p) => p.docs.filter((d) => d.repoId === repoId));
  }

  /**
   * リポジトリを閉じる。そのリポジトリを出している区画と、ほかの区画に残っているそのリポジトリのファイル・差分のタブも
   * 閉じる（保存していない変更の確認は呼ぶ側で）。フォーカスしていた区画を閉じたら、残った区画に移る
   */
  closeRepo(repoId: number) {
    const i = this.list.findIndex((r) => r.id === repoId);
    if (i < 0) return;
    this.list.splice(i, 1);
    refreshers.delete(repoId);
    for (const key of this.popped.keys()) {
      if (key.startsWith(`${repoId}\0`)) this.popped.delete(key);
    }
    const ids = paneIds(this.layout);
    const focusedAt = ids.indexOf(this.focusedPaneId ?? -1);
    for (const p of this.panes.filter((p) => p.repoId === repoId)) this.removePane(p.id);
    for (const p of [...this.panes]) {
      const left = p.docs.filter((d) => d.repoId !== repoId);
      if (left.length === p.docs.length) continue;
      p.docs = left;
      if (!left.some((d) => d.id === p.activeDocId)) {
        p.activeDocId = this.termsIn(p).length === 0 ? (left[0]?.id ?? null) : null;
      }
      if (this.isEmpty(p) && this.panes.length > 1) this.removePane(p.id);
    }
    if (this.panes.length === 0) {
      this.layout = null;
      this.activeId = null;
      this.focusedPaneId = null;
      const next = this.list[Math.min(i, this.list.length - 1)];
      if (next) this.select(next.id);
    } else if (!this.pane(this.focusedPaneId)) {
      const rest = paneIds(this.layout);
      this.focusPane(rest[Math.max(0, Math.min(focusedAt - 1, rest.length - 1))] ?? rest[0]);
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
  private show(pane: Pane, repoId: number, path: string, open: "ifNew" | "ifNone" | "never") {
    for (const t of this.termsIn(pane)) t.pane = null;
    pane.repoId = repoId;
    pane.path = path;
    pane.activeTermId = null;
    pane.activeDocId = null;
    const repo = this.find(repoId);
    if (!repo) return;
    const group = this.group(repo, path);
    const claimed = group?.terms.filter((t) => t.pane == null) ?? [];
    for (const t of claimed) t.pane = pane.id;
    const active = claimed.find((t) => t.id === group?.activeTermId) ?? claimed[0];
    if (active) {
      pane.activeTermId = active.id;
      active.unread = false;
    } else if (open === "ifNone" || (open === "ifNew" && !group)) {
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
  addTerminal(paneId: number | null, command: string | null = null, presetName: string | null = null) {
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
      presetName,
      sequence: group.seq,
      exited: false,
      unread: false,
      status: null,
      pane: pane.id,
      focusRequest: 0,
      command,
      agent: AGENT_COMMAND.test(command ?? ""),
      paste: null,
    });
    group.activeTermId = id;
    pane.activeTermId = id;
    pane.activeDocId = null;
    this.onchange();
  }

  selectTerminal(termId: number) {
    const found = this.termById(termId);
    const pane = found && this.pane(found.term.pane);
    if (!found || !pane) return;
    pane.activeTermId = termId;
    pane.activeDocId = null;
    found.group.activeTermId = termId;
    found.term.unread = false;
    this.focusPane(pane.id);
    this.onchange();
  }

  jumpToBlockedTerminal(termId: number) {
    const found = this.termById(termId);
    if (!found || found.term.exited || found.term.status?.state !== "blocked") return;
    this.bringTerminal(found);
  }

  /** ターミナルを表に出してキー入力を渡す。裏にあるときは、その worktree を表示して引き取る */
  private bringTerminal({ repo, group, term }: { repo: Repo; group: TermGroup; term: TermTab }) {
    if (term.pane === null) {
      this.selectWorktree(repo.id, group.path);
      term.pane = this.focusedPaneId;
    }
    this.selectTerminal(term.id);
    term.focusRequest += 1;
  }

  /**
   * 指示の送り先にできる、worktree の動いているターミナル。preferred はエージェントが動いているもののうち最後に選んだもの
   * （なければ null。新しくエージェントを起動して渡す）
   */
  agentTargets(repoId: number, worktree: string): { terms: TermTab[]; preferred: TermTab | null } {
    const repo = this.find(repoId);
    const group = repo && this.group(repo, worktree);
    const terms = group?.terms.filter((t) => !t.exited) ?? [];
    const agents = terms.filter((t) => t.agent);
    const preferred =
      agents.find((t) => t.id === group?.activeTermId) ?? agents.find((t) => t.pane !== null) ?? agents[0] ?? null;
    return { terms, preferred };
  }

  /** ターミナルの入力欄に文を貼り、そのターミナルに移る（Enter は押さない。確かめてから利用者が送る） */
  pasteToTerminal(termId: number, text: string) {
    const found = this.termById(termId);
    if (!found || found.term.exited) {
      this.notify(tr("送り先のターミナルが閉じています"), true);
      return;
    }
    found.term.paste = { id: nextId++, text };
    this.bringTerminal(found);
  }

  /** 今のターミナルの次に並ぶ対応待ちへ移る。末尾から先頭へ戻る */
  nextBlockedTerminal() {
    const blocked = this.blockedTerminals;
    if (blocked.length === 0) return;
    const pane = this.focusedPane;
    const current = pane?.activeDocId == null ? pane?.activeTermId : null;
    const i = blocked.findIndex(({ term }) => term.id === current);
    this.jumpToBlockedTerminal(blocked[(i + 1) % blocked.length].term.id);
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
    if (this.isEmpty(pane) && this.panes.length > 1) this.closePane(pane.id);
    this.onchange();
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
    to.activeDocId = null;
    term.unread = false;
    if (!from || from === to) return;
    if (from.activeTermId === term.id) from.activeTermId = this.termsIn(from)[0]?.id ?? null;
    if (!this.isEmpty(from)) return;
    if (from.id === keep) this.addTerminal(from.id);
    else this.removePane(from.id);
  }

  /** フォーカスしている区画のタブ（ターミナル、ファイル・差分の順）を delta だけ移動する（端で折り返す） */
  cycleTerminal(delta: number) {
    const pane = this.focusedPane;
    if (!pane) return;
    const tabs = [
      ...this.termsIn(pane).map((t) => ({ term: true, id: t.id })),
      ...pane.docs.map((d) => ({ term: false, id: d.id })),
    ];
    if (tabs.length === 0) return;
    const i = tabs.findIndex((t) =>
      pane.activeDocId == null ? t.term && t.id === pane.activeTermId : t.id === pane.activeDocId,
    );
    const next = tabs[(i + delta + tabs.length) % tabs.length];
    if (next.term) this.selectTerminal(next.id);
    else this.selectDoc(next.id);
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
    if (!t) return;
    const before = t.status?.state;
    t.status = status;
    if (status) t.agent = true;
    // 入力待ち・エラー・完了に変わったら、見ていなければ知らせる（同じ状態のままなら知らせ直さない）
    if (status && ALERT_STATES.has(status.state) && status.state !== before) alertUnseen();
  }

  markExited(repoId: number, path: string, termId: number) {
    const t = this.findTerm(repoId, path, termId);
    if (t) {
      t.exited = true;
      t.agent = false;
    }
  }

  markUnread(repoId: number, path: string, termId: number) {
    const t = this.findTerm(repoId, path, termId);
    if (t && !t.unread && !this.visible(t)) t.unread = true;
  }

  /**
   * 状態を入れ替える。前と同じなら入れ替えない（定期的に取り直すたびに一覧を描き直さない）。
   * 前の状態は JSON で覚えておき、比べるたびに状態をたどらずに済ませる
   */
  private setRepoStatus(repo: Repo, status: RepoStatus | null) {
    const json = JSON.stringify(status);
    if (repo.status !== null && statusJson.get(repo) === json) return;
    statusJson.set(repo, json);
    repo.status = status;
  }

  /**
   * worktree の一覧と状態を取り直す。リポジトリごとに 1 本ずつ動かし、取り直している間に頼まれたら（pull の後など）
   * 終わった後にもう一度取り直す
   */
  refresh(repoId: number): Promise<void> {
    let run = refreshers.get(repoId);
    if (!run) {
      run = coalesce(async () => {
        const repo = this.find(repoId);
        if (!repo) return;
        try {
          const status = await repoStatus(repo.distro, repo.path);
          this.setRepoStatus(repo, status);
          repo.error = status.kind === "no_dir" ? tr("フォルダが見つかりません: {0}", repo.path) : "";
        } catch (e) {
          repo.error = String(e);
        }
      });
      refreshers.set(repoId, run);
    }
    return run();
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

  /** エクスプローラーで開く（フォルダ）・表示する（ファイルを選んだ状態にする） */
  reveal(repoId: number, path: string, select: boolean) {
    revealInExplorer(this.distroName(repoId), path, select).catch((e) =>
      this.notifyError(tr("エクスプローラーで開けません"), e),
    );
  }

  /** 失敗を知らせる。バーには理由の 1 行を出し、全文はマウスを乗せたときに出す */
  notifyError(prefix: string, e: unknown) {
    this.notify(`${prefix}: ${errorLine(e)}`, true, String(e));
  }

  /** アプリで最後に pop した stash（リポジトリと worktree ごと）。conflict したら git が残すので、AI への依頼文に使う（描き直しには使わない） */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  private popped = new Map<string, Stash>();

  /** stash を pop する（その worktree で最後に pop したものとして覚える） */
  stashPop(repoId: number, path: string, stash: Stash): Promise<boolean> {
    this.popped.set(`${repoId}\0${path}`, stash);
    return this.runOp(repoId, path, { op: "stash_pop", hash: stash.hash }, "stash pop");
  }

  /**
   * conflict の解決を AI に頼む。その worktree のターミナルを出している区画（フォーカスしている区画を優先）に
   * 新しいターミナルを開き、依頼文を引数にして CLI を起動する。ターミナルの区画がなければ、フォーカスしている区画の下に作る
   */
  askToResolve(repoId: number, path: string, files: string[], cli: AgentCli) {
    const repo = this.find(repoId);
    if (!repo) return;
    // pop の conflict なら git が stash を残している（消えていれば、もう pop の conflict ではない）
    const popped = this.popped.get(`${repoId}\0${path}`);
    const kept = repo.status?.kind === "repo" && popped && repo.status.stashes.some((s) => s.hash === popped.hash);
    const command = agentCommand(cli, conflictPrompt(files, kept ? popped : null));

    this.startAgent(repoId, path, cli, command);
    this.notify(tr("{0} に conflict の解決を頼みました（{1} 件）", cli, files.length));
  }

  /**
   * worktree の新しいターミナルでコマンド（依頼文を渡してエージェントを起動する）を動かす。その worktree を出している
   * 区画にターミナルがあればそこに、なければ下に区画を足して開く。
   * 起動プリセットと同じく、プロンプトを出す前にシェルの引数として実行する（シェルに打ち込むと、エージェントが
   * 画面を描くまでの間、長いコマンドが見えてしまう）。タブには CLI の名前を出す
   */
  startAgent(repoId: number, path: string, cli: AgentCli, command: string) {
    const focused = this.focusedPane;
    if (!this.find(repoId) || !focused || !this.layout) return;
    const showing = this.panes.filter((p) => p.repoId === repoId && p.path === path);
    let pane =
      [focused, ...showing].find((p) => showing.includes(p) && this.termsIn(p).length > 0) ??
      (showing.includes(focused) && focused.docs.length === 0 ? focused : undefined);
    if (!pane) {
      pane = this.newPane(repoId, path);
      this.layout = insertPane(this.layout, focused.id, "bottom", pane.id);
      this.show(pane, repoId, path, "never");
    }
    this.addTerminal(pane.id, command, AGENT_NAMES[cli]);
    this.focusPane(pane.id);
  }

  /** worktree で git の操作をして、結果を知らせる */
  async runOp(repoId: number, path: string, op: GitOp, label: string): Promise<boolean> {
    const repo = this.find(repoId);
    if (!repo || repo.busy) return false;
    repo.busy = label;
    let ok = false;
    try {
      const out = await repoOp(repo.distro, path, op);
      this.notify(out ? `${label}: ${out}` : tr("{0}しました", label));
      ok = true;
    } catch (e) {
      this.notifyError(tr("{0}に失敗", label), e);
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
        this.notify(tr("「{0}」は別の worktree で使っているので、そちらに移りました", branch));
      }
      return;
    }
    await this.runOp(repoId, repo.selected, { op: "switch", branch }, tr("「{0}」に切り替え", branch));
  }

  /** リモートのブランチから追跡ブランチを作って切り替える（`git switch --track origin/x`） */
  async trackBranch(repoId: number, remoteBranch: string) {
    const repo = this.find(repoId);
    if (!repo) return;
    await this.runOp(
      repoId,
      repo.selected,
      { op: "track", remote_branch: remoteBranch },
      tr("「{0}」に切り替え", remoteBranch),
    );
  }

  async openGitKraken(repoId: number, path: string) {
    const repo = this.find(repoId);
    if (!repo) return;
    try {
      await openInGitKraken(repo.distro, path);
      this.notify(tr("GitKraken で開きます: {0}", path));
    } catch (e) {
      this.notifyError(tr("GitKraken を開けません"), e);
    }
  }

  async copy(text: string, what: string) {
    try {
      await writeText(text);
      this.notify(tr("{0}をコピーしました: {1}", what, text));
    } catch (e) {
      this.notifyError(tr("コピーできません"), e);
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

/** エラーの理由の 1 行（git の `fatal:` / `error:` の行、なければ最初の行） */
export function errorLine(e: unknown): string {
  const lines = String(e).split("\n");
  return (lines.find((l) => /^(fatal|error):/.test(l.trim())) ?? lines[0]).trim();
}

/** ターミナルの並びの印（いちばん急ぎの状態と、見ていない出力があるか） */
export function termsMark(terms: TermTab[]): { status: AgentStatus | null; unread: boolean } {
  return { status: mostUrgent(terms.map((t) => t.status)), unread: terms.some((t) => t.unread) };
}
