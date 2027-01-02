import { tr } from "$lib/i18n/i18n.svelte";
import { agentCliOf } from "$lib/domain/agent";
import {
  appendRight,
  equalizeAll,
  insertPane,
  movePane,
  paneIds,
  paneRects as layoutRects,
  splitPlace,
  type PaneRect,
  type Side,
  removePane,
} from "$lib/domain/layout";
import type { Pane, Repo, TermGroup, WorktreeItem } from "./types";
import { worktreeItems } from "./labels";
import type { PinKind } from "./pins.svelte";
import { WorkspaceStatus } from "./status";
import { newId } from "./ids";

/** 区画の並びと、区画に出す worktree・リポジトリの選び方 */
export abstract class WorkspacePanes extends WorkspaceStatus {
  /** 開き直してから、まだ状態を取り終えていないリポジトリと、その取り終わり */
  protected readonly restoring = new Map<number, Promise<void>>();
  /** 状態が分かってから行う、いちばん新しい操作（{@link afterStatus}） */
  private waiting: object | null = null;

  /**
   * 開き直したばかりで、リポジトリの選んでいた worktree が残っているかまだ分からなければ、分かってから act を行い、
   * true を返す（消えた場所でターミナルを開かないように）。その間にほかの区画・タブ・ワークスペースへ移るか、
   * リポジトリを閉じたら行わない
   */
  protected afterStatus(repo: Repo, act: () => void): boolean {
    this.waiting = null;
    const checking = this.restoring.get(repo.id);
    if (!checking || repo.selected === repo.path) return false;
    const mine = (this.waiting = {});
    const focused = this.focusedPaneId;
    void checking.then(() => {
      const stayed = this.waiting === mine && this.focusedPaneId === focused && !this.hidden;
      if (stayed && this.find(repo.id)) act();
    });
    return true;
  }

  /**
   * リポジトリのタブを選ぶ。どこかの区画に出していればそこに移る。出していなければ、ほかの区画の中身は入れ替えずに
   * 並びの右端に区画を足し、選んでいる worktree を出す（裏にあるターミナルを引き取り、なければ開く）
   */
  select(repoId: number) {
    const repo = this.find(repoId);
    if (!repo || this.afterStatus(repo, () => this.select(repoId))) return;
    const path = this.landingPath(repo);
    const mine = this.panes.filter((p) => p.repoId === repoId);
    // 消えた worktree を出したまま、ターミナルのなくなった区画は、出していることにしない
    // （そこに戻ると、また消えた場所に留まる）。区画を足さずに、そこへ出す
    const stale = (p: Pane) => this.isStale(repo, p);
    // 消えた worktree から戻るときは、同じリポジトリのほかの worktree の区画より、メインの worktree を出すことを先にする
    const back = path !== repo.selected;
    const shown = mine.find((p) => p.path === path) ?? (back ? undefined : mine.find((p) => !stale(p)));
    const reuse = mine.find(stale);
    if (shown) {
      this.focusPane(shown.id);
    } else if (reuse) {
      this.showKeepingDocs(reuse, repoId, path);
      this.focusPane(reuse.id);
      this.onchange();
    } else if (!this.layout) {
      this.selectWorktree(repoId, path);
    } else {
      const created = this.newPane(repoId, path);
      this.layout = appendRight(this.layout, created.id);
      this.show(created, repoId, path, "ifNone");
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

  /**
   * worktree を選ぶ。どこかの区画に出していればそこに移り、なければフォーカスしている区画に出す。
   * 初めて選んだ worktree ではターミナルを 1 つ開く。
   * split（左の一覧から選んだとき）なら、フォーカスしている区画に動いているターミナルがあるときは、その下に区画を足して
   * 出す（動いているターミナルを裏に回して見えなくしないように）。ただし、消えた worktree で引き取るターミナルもなければ
   * 足さない（空の区画が残るため）。対応待ちへの移動や指示の貼り付けは split にしない（移るたびに区画が増えないように）
   */
  selectWorktree(repoId: number, path: string, split = false) {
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
    if (split && focused && this.layout && this.splitsFor(focused, repo, path)) {
      const created = this.newPane(repoId, path);
      this.insertNear(focused.id, created);
      // 足した区画は空にしない（裏のターミナルがなければ開く。フォルダのない worktree では開かない）
      this.show(created, repoId, path, "ifNone");
      this.focusPane(created.id);
      this.onchange();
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
   * 引き取るものがないとき、open が ifNew なら初めての worktree だけ、ifNone なら必ずターミナルを開く。
   * フォルダのない worktree（{@link missingFolder}）では開かない（ない場所でシェルを起動しないように）
   */
  protected show(pane: Pane, repoId: number, path: string, open: "ifNew" | "ifNone" | "never") {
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
    } else if ((open === "ifNone" || (open === "ifNew" && !group)) && !this.missingFolder(repo, path)) {
      this.addTerminal(pane.id);
    }
  }

  /**
   * 区画を足す場所（{@link splitPlace}。target の区画の長いほうの辺で分け、狭すぎればいちばん大きい区画を分ける）
   */
  protected placeFor(target: number): { paneId: number; side: "right" | "bottom" } {
    const rects = this.paneRects();
    return splitPlace(target, paneIds(this.layout), (id) => rects.get(id) ?? null);
  }

  /**
   * 区画ごとの位置と大きさ（区画を並べる場所の左上から）。最大化している間も、元の並びでのもの（測った値ではなく、
   * 並びと場所の大きさから求める）。大きさが分からなければ空
   */
  paneRects(layout = this.layout): Map<number, PaneRect> {
    const area = this.areaSize();
    return layout && area ? layoutRects(layout, { x: 0, y: 0, w: area.w, h: area.h }) : new Map();
  }

  /**
   * 区画ごと動かすときに、落とすと区画が入る場所（区画を並べる場所の左上から）。端に落とすと、元の場所から外してから
   * 入れるので、今の区画の半分とは限らない（ドラッグ中の枠を、落とした後の場所に出すのに使う）
   */
  /** target の区画の side 側に区画を足したときに、足した区画が入る場所（区画を並べる場所の左上から） */
  previewInsert(target: number, side: Side): PaneRect | null {
    if (!this.layout) return null;
    const added = -1;
    return this.paneRects(insertPane(this.layout, target, side, added)).get(added) ?? null;
  }

  previewPaneMove(paneId: number, target: number, zone: Side): PaneRect | null {
    if (!this.layout || paneId === target) return null;
    return this.paneRects(movePane(this.layout, paneId, target, zone)).get(paneId) ?? null;
  }

  /** 足した区画 created を、target の近くの {@link placeFor} の場所に入れる */
  protected insertNear(target: number, created: Pane) {
    if (!this.layout) return;
    const { paneId, side } = this.placeFor(target);
    this.layout = insertPane(this.layout, paneId, side, created.id);
  }

  /**
   * 区画の最大化（フォーカスしている区画だけを右側いっぱいに出す）を切り替える。ほかの区画のターミナルは止めずに隠すだけ。
   * 区画を足す・閉じる・ほかの区画に移ると元の並びに戻る。保存しない
   */
  toggleMaximize(paneId: number | null = this.focusedPaneId) {
    const pane = this.pane(paneId);
    if (!pane) return;
    if (this.maximized === pane.id || this.panes.length < 2) {
      this.restoreLayout();
      return;
    }
    this.focusPane(pane.id);
    this.maximized = pane.id;
  }

  /** すべての区画を同じ大きさにそろえる（分割ごとに、その中の区画を同じ大きさにする） */
  equalizePanes() {
    if (!this.layout) return;
    this.layout = equalizeAll(this.layout);
    this.onchange();
  }

  /** 区画をフォーカスする。上のタブと左の一覧はフォーカスしている区画のリポジトリを出す */
  focusPane(paneId: number | null) {
    const pane = this.pane(paneId);
    if (!pane) return;
    // ほかの区画に移ったら、最大化をやめて元の並びに戻す
    if (this.maximized !== null && this.maximized !== pane.id) this.restoreLayout();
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

  /** worktree の一覧の項目（画面に出す並び。ピン留めしたものはメインの worktree のすぐ後） */
  worktreeItems(repo: Repo): WorktreeItem[] {
    return worktreeItems(repo, this.pinnedNames(repo, "worktree"));
  }

  /** worktree・branch をピン留めする・外す。リポジトリの状態が分からなければ何もしない */
  togglePin(repoId: number, kind: PinKind, name: string) {
    const repo = this.find(repoId);
    const key = repo && this.noteRepo(repo);
    if (!key) return;
    this.pins.toggle(key, kind, name);
    // マウスを乗せて並びを止めていても、利用者が動かしたものはすぐに動かす（新しい並びで止め直す）
    if (kind === "worktree" && repo.worktreeOrder) this.holdWorktreeOrder(repoId, true);
  }

  /**
   * worktree の一覧の並びを止める（hold）・戻す。マウスを一覧に乗せている間、エージェントのコミットで並びが入れ替わって、
   * クリックしようとした行が動かないようにする。キーで移る順（`cycleWorktree`）も同じ並びを使う
   */
  holdWorktreeOrder(repoId: number, hold: boolean) {
    const repo = this.find(repoId);
    if (!repo) return;
    repo.worktreeOrder = null;
    if (hold) repo.worktreeOrder = this.worktreeItems(repo).map((it) => it.path);
  }

  /** 表示中のリポジトリの worktree を delta だけ移動する（端で折り返す） */
  cycleWorktree(delta: number) {
    const repo = this.active;
    if (!repo) return;
    const items = this.worktreeItems(repo);
    if (items.length === 0) return;
    const i = items.findIndex((it) => it.path === repo.selected);
    this.selectWorktree(repo.id, items[(i + delta + items.length) % items.length].path);
  }

  /**
   * 区画にターミナルを開く（区画の worktree で）。開いたら true。区画のフォルダがなければ（{@link missingFolder}）
   * 開かずに知らせる（ない場所を `wsl.exe --cd` に渡さないように。シェルを作るのはここだけなので、
   * ボタン・キー・起動プリセット・指示の依頼のどれから開いても同じように止まる）
   */
  addTerminal(
    paneId: number | null,
    command: string | null = null,
    presetName: string | null = null,
    pinnedDistro: string | null = null,
  ): boolean {
    const pane = this.pane(paneId);
    const repo = pane && this.find(pane.repoId);
    if (!pane || !repo) return false;
    if (this.refuseMissing(repo, pane.path)) return false;
    const { group, id } = this.newTerm(repo, pane.path, pane.id, command, presetName, pinnedDistro);
    group.activeTermId = id;
    pane.activeTermId = id;
    pane.activeDocId = null;
    this.onchange();
    return true;
  }

  /** ターミナルを worktree のまとまりに加える（シェルは、加えたものを画面が見て開く）。pane が null なら裏で動かす */
  protected newTerm(
    repo: Repo,
    path: string,
    pane: number | null,
    command: string | null,
    presetName: string | null,
    pinnedDistro: string | null,
  ): { group: TermGroup; id: number } {
    let group = this.group(repo, path);
    if (!group) {
      repo.groups.push({ path: path, terms: [], activeTermId: null, seq: 0 });
      group = this.group(repo, path)!;
    }
    group.seq += 1;
    const id = newId();
    group.terms.push({
      id,
      title: "",
      presetName,
      sequence: group.seq,
      exited: false,
      unread: false,
      lastOutput: null,
      distro: null,
      pinnedDistro,
      cli: agentCliOf(command),
      resume: null,
      resumeFrom: null,
      touched: false,
      hidden: 0,
      note: null,
      status: null,
      pane,
      focusRequest: 0,
      command,
      agent: agentCliOf(command) !== null,
      paste: null,
      draft: false,
      hookState: null,
    });
    return { group, id };
  }

  /** フォルダがなければ（{@link missingFolder}）、ターミナルを開けないことを知らせて true */
  protected refuseMissing(repo: Repo, path: string): boolean {
    if (!this.missingFolder(repo, path)) return false;
    this.notify(tr("フォルダがもうないので、ターミナルを開けません: {0}", path), true);
    return true;
  }

  /**
   * 区画を閉じる。中のターミナルは裏に回る（止めない。左の一覧から選び直せる）。残った最後の区画が空なら
   * {@link leaveVanished}
   */
  closePane(paneId: number) {
    if (this.panes.length < 2) return;
    const ids = paneIds(this.layout);
    const i = ids.indexOf(paneId);
    this.removePane(paneId);
    if (this.focusedPaneId === paneId || this.focusedPaneId == null) {
      const rest = paneIds(this.layout);
      this.focusPane(rest[Math.max(0, Math.min(i - 1, rest.length - 1))] ?? null);
    }
    this.leaveVanished();
    this.onchange();
  }

  /**
   * 区画をまとめて閉じる。先にすべての区画のターミナルを裏に回してから閉じる（最大化しているときに元の並びへ戻しても、
   * 閉じる区画のターミナルを見えたものとして扱わないように）
   */
  closePanes(paneIds: number[]) {
    // 最後の 1 つの区画は閉じないので、すべてを指したときは最後のものを残す（そのターミナルは裏に回さない）
    const closing = paneIds.filter((id) => this.pane(id));
    if (closing.length >= this.panes.length) closing.splice(this.panes.length - 1);
    for (const id of closing) {
      const pane = this.pane(id);
      if (pane) for (const t of this.termsIn(pane)) t.pane = null;
    }
    for (const id of closing) this.closePane(id);
  }

  /** タブを閉じて空になった区画の後始末。ほかに区画があれば閉じ、最後の 1 つなら {@link leaveVanished} */
  protected settleEmptied(pane: Pane) {
    if (!this.isEmpty(pane)) return;
    if (this.panes.length > 1) {
      this.closePane(pane.id);
      return;
    }
    this.leaveVanished();
  }

  /**
   * pane に別の worktree（repo の path）を出すとき、pane を入れ替えずに区画を足すか。pane に動いているターミナルが
   * あれば足す（入れ替えると、動いているターミナルが裏に回って消えたように見えるため）。ただし、フォルダのない worktree で
   * 引き取るターミナルもなければ足さない（空の区画が残るため）
   */
  protected splitsFor(pane: Pane, repo: Repo, path: string): boolean {
    if (!this.termsIn(pane).some((t) => !t.exited)) return false;
    const claimable = this.group(repo, path)?.terms.some((t) => t.pane == null) ?? false;
    return claimable || !this.missingFolder(repo, path);
  }

  /** 消えた worktree を出したまま、ターミナルのなくなった区画（空か、ファイルのタブだけ）か */
  protected isStale(repo: Repo, pane: Pane): boolean {
    return pane.repoId === repo.id && this.termsIn(pane).length === 0 && this.vanished(repo, pane.path);
  }

  /**
   * 区画に worktree を出し直す。ファイルのタブ（編集中の内容も）はそのまま残し、ターミナルがなければ見ていたファイルの
   * タブを出し続ける（新しくターミナルは開かない）
   */
  protected showKeepingDocs(pane: Pane, repoId: number, path: string) {
    const doc = pane.activeDocId;
    this.show(pane, repoId, path, pane.docs.length > 0 ? "never" : "ifNew");
    if (pane.activeTermId == null) pane.activeDocId = doc ?? pane.docs[0]?.id ?? null;
  }

  /**
   * 最後の 1 つの区画が空で、出している worktree が一覧から消えていれば（エージェントが消したなど。フォルダだけ消えて
   * prunable になったものも）、メインの worktree に出し直す（消えた場所のまま残すと、区画を閉じる手段がないため）。
   * タブを閉じきったとき・ほかの区画やリポジトリを閉じて最後の区画が残ったときと、消えたことが分かったとき（状態を
   * 取り直したとき）に見る
   */
  protected leaveVanished() {
    const pane = this.panes.length === 1 ? this.panes[0] : null;
    if (!pane || !this.isEmpty(pane)) return;
    const repo = this.find(pane.repoId);
    if (!repo || !this.vanished(repo, pane.path)) return;
    this.show(pane, repo.id, this.mainPath(repo), "ifNew");
    this.focusPane(pane.id);
    this.onchange();
  }

  /**
   * リポジトリのタブを選んだとき・区画に落としたときに出す worktree。選んでいた worktree が一覧から消えていて、
   * そこにターミナルも残っていなければ、メインの worktree（消えた場所に新しいターミナルを開き直さないように）
   */
  protected landingPath(repo: Repo): string {
    const left = this.group(repo, repo.selected)?.terms.length ?? 0;
    return left === 0 && this.vanished(repo, repo.selected) ? this.mainPath(repo) : repo.selected;
  }

  /** worktree が一覧から消えたか（フォルダだけ消えて prunable になったものも）。git の状態がまだなければ false */
  vanished(repo: Repo, path: string): boolean {
    const status = repo.status;
    return status?.kind === "repo" && !status.worktrees.some((w) => w.path === path && !w.prunable);
  }

  /**
   * シェルを起動できないパスか。worktree が一覧から消えた（{@link vanished}）か、状態の取り直しでタブのフォルダ（メインの
   * worktree か、git でないフォルダ）がないと分かったとき（`no_dir`）のそのフォルダとその下。`no_dir` のときは worktree の
   * 一覧が取れないので、タブのフォルダの外にある worktree は止めない（フォルダがあるかどうか分からないため）
   */
  missingFolder(repo: Repo, path: string): boolean {
    if (repo.status?.kind !== "no_dir") return this.vanished(repo, path);
    const root = repo.path.endsWith("/") ? repo.path : `${repo.path}/`;
    return path === repo.path || path.startsWith(root);
  }

  /** メインの worktree のパス（bare なら開いたフォルダ） */
  mainPath(repo: Repo): string {
    const status = repo.status;
    return (status?.kind === "repo" && status.worktrees.find((w) => w.is_main && !w.bare)?.path) || repo.path;
  }

  protected override statusChanged() {
    this.leaveVanished();
  }

  protected removePane(paneId: number) {
    const pane = this.pane(paneId);
    if (!pane) return;
    // 閉じる区画のターミナルを裏に回してから元の並びに戻す（閉じる区画のターミナルを、見えたものとして扱わないように）
    for (const t of this.termsIn(pane)) t.pane = null;
    this.restoreLayout();
    this.panes.splice(this.panes.indexOf(pane), 1);
    this.layout = this.layout && removePane(this.layout, paneId);
    if (this.focusedPaneId === paneId) this.focusedPaneId = null;
  }

  /** 区画を分けて、同じ worktree のターミナルを新しく開く */
  splitPane(paneId: number, side: Side) {
    const pane = this.pane(paneId);
    const repo = pane && this.find(pane.repoId);
    if (!pane || !repo || !this.layout) return;
    // フォルダがなければ、区画を足す前に止める（ターミナルを開けない空の区画を残さないように）
    if (this.refuseMissing(repo, pane.path)) return;
    const created = this.newPane(pane.repoId, pane.path);
    this.layout = insertPane(this.layout, paneId, side, created.id);
    this.addTerminal(created.id);
    this.focusPane(created.id);
    this.onchange();
  }
}
