import { tr } from "$lib/i18n/i18n.svelte";
import type { AgentStatus } from "$lib/domain/agentStatus";
import type { DragSource } from "$lib/state/drag.svelte";
import { driveLetters } from "$lib/domain/paths";
import { insertPane, movePane, removePane, swapPanes, type PaneRect, type Side, type Zone } from "$lib/domain/layout";
import {
  AGENT_NAMES,
  agentCliOfApp,
  fitsCommandLine,
  resumeCommand,
  type QueueDest,
  type AgentCli,
  type LineRef,
} from "$lib/domain/agent";
import type { TermTab, Pane, TermGroup, Repo, AgentNote, AgentTerminals } from "./types";
import { worktreeName } from "./labels";
import { WorkspacePanes } from "./panes";
import { newId } from "./ids";

/** シェルを開いてからこれだけ終わらなければ、動き出したとみなす（前回の会話を続けたとき・依頼を渡したとき） */
const SETTLE_MS = 15_000;

/** 見ていないときに知らせる状態（こちらが何かするのを待っている・終わった） */
const ALERT_STATES = new Set<AgentStatus["state"]>(["blocked", "error", "done"]);

/** ターミナルのタブ（選ぶ・閉じる・区画の間で動かす）、中のプログラムの状態、エージェントへの依頼 */
export abstract class WorkspaceTerminals extends WorkspacePanes {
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

  /** ターミナルの一覧（Ctrl+Shift+L）で選んだターミナルに移る（終わったものも、残っていれば出す） */
  jumpToTerminal(termId: number) {
    const found = this.termById(termId);
    if (found) this.bringTerminal(found);
  }

  /** ターミナルを表に出してキー入力を渡す。裏にあるときは、その worktree を表示して引き取る */
  protected bringTerminal({ repo, group, term }: { repo: Repo; group: TermGroup; term: TermTab }) {
    if (term.pane === null) {
      this.selectWorktree(repo.id, group.path);
      term.pane = this.focusedPaneId;
    }
    this.selectTerminal(term.id);
    term.focusRequest += 1;
  }

  /**
   * worktree の差分・ファイルへの指示の送り先にできるターミナル。その worktree のもののほか、同じリポジトリのほかの
   * worktree のものも選べる（メインの worktree で頼んだエージェントが、別の worktree を書き換えた
   * ときに、頼んだターミナルへ返せるように）。エージェントが動いていると分からないものも含める（分からない CLI を手で
   * 動かしていることがあり、選んだ後で候補から消えないようにもするため）。ディストリビューションが違ってパスの通じないものは含めない。最初に選ぶのは、
   * その worktree のエージェント、なければ選んでいる worktree のエージェント
   */
  agentTargets(repoId: number, worktree: string): AgentTerminals {
    const repo = this.find(repoId);
    if (!repo) return { terms: [], preferred: null, others: [] };
    // チーフは別の送り先として出す（担当への指示を、チーフの入力欄に貼らないように）
    const chief = this.chiefs.current?.termId;
    const running = (path: string) => this.group(repo, path)?.terms.filter((t) => !t.exited && t.id !== chief) ?? [];
    const distro = this.distroName(repoId);
    // 選んでいる worktree のものを先に出す
    const others = [...repo.groups]
      .filter((g) => g.path !== worktree)
      .sort((a, b) => Number(b.path === repo.selected) - Number(a.path === repo.selected))
      .flatMap((g) =>
        running(g.path)
          .filter((t) => !t.distro || !distro || t.distro === distro)
          .map((term) => ({ term, name: worktreeName(repo, g.path) })),
      );
    const pick = (path: string, among: TermTab[]) =>
      among.find((t) => t.id === this.group(repo, path)?.activeTermId) ??
      among.find((t) => t.pane !== null) ??
      among[0] ??
      null;
    const terms = running(worktree);
    const own = pick(
      worktree,
      terms.filter((t) => t.agent),
    );
    const selectedIds = new Set(running(repo.selected).map((t) => t.id));
    const selected = pick(
      repo.selected,
      others.map((o) => o.term).filter((t) => t.agent && selectedIds.has(t.id)),
    );
    return { terms, preferred: own ?? selected, others };
  }

  /** ターミナルの入力欄に文を貼り、そのターミナルに移る（Enter は押さない。確かめてから利用者が送る）。貼れたら true */
  pasteToTerminal(termId: number, text: string): boolean {
    const found = this.termById(termId);
    if (!found || found.term.exited) {
      this.notify(tr("送り先のターミナルが閉じています"), true);
      return false;
    }
    found.term.paste = { id: newId(), text };
    found.term.draft = true;
    this.bringTerminal(found);
    return true;
  }

  /**
   * ターミナルの入力欄に文を貼り、Enter も押す（CLI が指示を待っていると分かるときだけ使う）。送れたら true。貼った後に
   * 利用者がキーを押した・CLI の状態が変わったときは、貼ったままにして false
   */
  protected submitToTerminal(termId: number, text: string): Promise<boolean> {
    const term = this.termById(termId)?.term;
    if (!term || term.exited) return Promise.resolve(false);
    return new Promise((resolve) => {
      term.paste = { id: newId(), text, submit: resolve };
      // CLI が作業を始めるまで、次の文を続けて送らない
      term.draft = true;
    });
  }

  /** 中のプログラムへの入力があった（作業を始めるまで、打ちかけの文があるものとして扱う） */
  markDraft(repoId: number, path: string, termId: number, draft = true) {
    const t = this.findTerm(repoId, path, termId);
    if (t) t.draft = draft;
  }

  /** ターミナルを表に出す。同じ区画でファイル・差分を見ていれば、それを隠さないよう隣に区画を足して出す */
  protected showBeside(termId: number) {
    const found = this.termById(termId);
    if (!found) return;
    const { repo, group, term } = found;
    const pane = this.pane(term.pane);
    if (this.layout && !pane && this.focusedPaneId !== null) {
      const created = this.newPane(repo.id, group.path);
      this.insertNear(this.focusedPaneId, created);
      term.pane = created.id;
    } else if (this.layout && pane && pane.activeDocId !== null) {
      const created = this.newPane(repo.id, group.path);
      this.layout = insertPane(this.layout, pane.id, "right", created.id);
      this.moveTerm(term, created);
    }
    this.bringTerminal(found);
  }

  /**
   * worktree の裏のターミナルでコマンドを動かす（区画とフォーカスは変えない）。開いたターミナルの ID。フォルダがなければ null
   */
  protected runInBackground(
    repoId: number,
    path: string,
    command: string,
    name: string,
    distro: string | null,
  ): number | null {
    const repo = this.find(repoId);
    if (!repo || this.missingFolder(repo, path) || !fitsCommandLine(command)) return null;
    return this.newTerm(repo, path, null, command, name, distro).id;
  }

  /**
   * ターミナルで Ctrl+V を押したときに、クリップボードに文字がなければ、画像（スクリーンショットなど）をターミナルの
   * ディストリビューションの一時フォルダに置き、貼る文（引用したパスと空白）を返す（WSL で動く CLI は Windows の
   * クリップボードの画像を読めないため）。画像がなければ null、置けなかったら知らせて空の文
   */
  async clipboardImage(termId: number): Promise<string | null> {
    const found = this.termById(termId);
    if (!found || found.term.exited) return "";
    // ターミナルを開いたときに決まったディストリビューション（まだなら、名前で指したもの。null は起動したときの既定）
    const distro = found.term.distro ?? found.term.pinnedDistro ?? found.repo.distro;
    try {
      return await this.backend.pasteImage(distro);
    } catch (e) {
      this.notifyError(tr("クリップボードの画像を貼れません"), e);
      return "";
    }
  }

  /**
   * 選んだ行への指示をためる（変更の一覧から、後でまとめて送る）。dest は一緒に覚える送り先（{@link QueueDest}）。自分で
   * 選んだものでなければ、前に選んだ送り先を替えない
   */
  queueReview(repoId: number, worktree: string, ref: LineRef, comment: string, dest: QueueDest | null = null) {
    if (dest && (dest.chosen || this.reviews.destOf(repoId, worktree) === null)) {
      this.reviews.chooseDest(repoId, worktree, dest.value);
    }
    // ファイルを読んだのと同じディストリビューション（既定のものも、起動したときの名前）
    const count = this.reviews.add(repoId, worktree, ref, comment, this.distroName(repoId) || null);
    this.notify(tr("指示をためました（{0} 件）。変更の一覧からまとめて送れます", count));
  }

  /** 区画に出しているターミナル（ファイル・差分を出しているときや、ターミナルがなければ null） */
  shownTerminal(paneId: number): TermTab | null {
    const pane = this.pane(paneId);
    if (!pane || pane.activeDocId != null) return null;
    return this.termsIn(pane).find((t) => t.id === pane.activeTermId && !t.exited) ?? null;
  }

  /**
   * エクスプローラーから区画に落としたファイル・フォルダ（Windows のパス）を、区画に出しているターミナルの入力欄に
   * WSL のパスにして貼る（引用して空白で区切り、最後に空白を足す。Enter は押さない）。ターミナルのディストリビューション
   * から同じパスで読めないもの（ほかのディストリビューション・ネットワーク共有）と改行を含むものは貼らずに知らせる。
   * パスを直している間に、そのターミナルを表に出していなくなったら（ファイルのタブを開いた・ワークスペースを
   * 切り替えたなど）、canPaste が false になったら（ダイアログを開いたなど）貼らない（見えていないターミナルに入力しない
   * ように）。ディストリビューションは、ターミナルを開いたときに決まったもの（まだ開いていなければ、名前で指したもの。
   * それもなければ分からないものとして、何も貼らない）。同じターミナルに続けて落としたものは、落とした順に貼る
   */
  dropFiles(paneId: number, paths: string[], canPaste: () => boolean = () => true): Promise<void> {
    const term = this.shownTerminal(paneId);
    if (!term) return Promise.resolve();
    const hidden = term.hidden;
    const previous = this.drops.get(term.id) ?? Promise.resolve();
    const run = previous.then(() => this.dropInto(paneId, term, hidden, paths, canPaste));
    this.drops.set(term.id, run);
    void run.then(() => {
      if (this.drops.get(term.id) === run) this.drops.delete(term.id);
    });
    return run;
  }

  /**
   * ターミナルごとの、シェルが開いて動き出したときに呼ぶもの（開けずに終わった・閉じたら呼ばずに忘れる）
   */
  private readonly openWaiters = new Map<number, () => void>();

  /** ターミナルごとの、まだ貼り終えていないドロップ（落とした順に貼るため。画面の描き直しには使わない） */
  private readonly drops = new Map<number, Promise<void>>();

  /** {@link dropFiles} の 1 回分。hidden は落としたときにターミナルが表から外れた回数 */
  private async dropInto(paneId: number, term: TermTab, hidden: number, paths: string[], canPaste: () => boolean) {
    const pane = this.pane(paneId);
    if (!pane || !this.visible(term) || term.hidden !== hidden || paths.length === 0) return;
    let dropped;
    try {
      dropped = await this.backend.droppedPaths(paths, term.distro ?? this.find(pane.repoId)?.distro ?? null);
    } catch (e) {
      this.notifyError(tr("落としたファイルのパスを直せません"), e);
      return;
    }
    // 直している間に一度でも表から外れたら（戻っていても）貼らない
    if (this.shownTerminal(paneId)?.id !== term.id || !this.visible(term) || term.hidden !== hidden || !canPaste()) {
      this.notify(tr("落とした先のターミナルが表に出ていないので、貼りませんでした"), true);
      return;
    }
    if (dropped.text) this.pasteToTerminal(term.id, `${dropped.text} `);
    if (dropped.skipped.length > 0) {
      const reason = tr(
        "このターミナルから読める場所に直せないパスは貼りません（ほかのディストリビューション・ネットワーク共有・マウントしていないドライブのファイル、改行を含むパス、ターミナルがまだ開いていないとき）:\n{0}",
        dropped.skipped.join("\n"),
      );
      // wslpath が直せないと答えたドライブ（Google ドライブなど、WSL が自動でマウントしないもの）は、どのドライブかと
      // マウントの仕方を知らせる。本文が切れても読めるよう、詳細にも同じ文を入れる
      const drives = driveLetters(dropped.unmounted);
      const mount =
        drives.length > 0
          ? tr(
              "{0} は WSL にマウントされていないので、貼りませんでした（{1} 個）。WSL で sudo mkdir -p /mnt/{2} && sudo mount -t drvfs {3} /mnt/{2} を動かすと貼れることがあります",
              drives.join("・"),
              dropped.skipped.length,
              drives[0][0].toLowerCase(),
              drives[0],
            )
          : null;
      this.notify(
        mount ??
          tr("貼れないパスがあるので、貼りませんでした（{0} 個）: {1}", dropped.skipped.length, dropped.skipped[0]),
        true,
        mount ? `${mount}\n\n${reason}` : reason,
      );
    }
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
    // 前回の会話を続けて開いたターミナルを、動き出す前に閉じたら、元の案内を戻す
    this.restoreResume(found.term);
    this.openWaiters.delete(termId);
    found.term.paste?.submit?.(false);
    const { group, term } = found;
    this.leavePane(term, () => {
      group.terms.splice(group.terms.indexOf(term), 1);
      if (group.activeTermId === termId) group.activeTermId = group.terms[0]?.id ?? null;
    });
  }

  /** ターミナルを区画から外して裏で動かし続ける（シェルは止めない）。区画の後始末は {@link closeTerminal} と同じ */
  hideTerminal(termId: number) {
    const term = this.termById(termId)?.term;
    if (term) this.leavePane(term, () => (term.pane = null));
  }

  /**
   * leave でターミナルを区画から外し、出すタブを選び直す。担当のターミナルなら、同じ区画に開いている依頼の全文に戻る
   * （全文から移ってきたのに、ほかのターミナルが出て全文が閉じたように見えないように）。それ以外は隣のターミナル、
   * なければファイル・差分のタブを出す。区画が空になれば {@link settleEmptied} */
  private leavePane(term: TermTab, leave: () => void) {
    const termId = term.id;
    const pane = this.pane(term.pane);
    const before = pane ? this.termsIn(pane) : [];
    leave();
    if (!pane) return;
    if (pane.activeTermId === termId) {
      const rest = this.termsIn(pane);
      const i = before.findIndex((t) => t.id === termId);
      const next = rest[Math.min(i, rest.length - 1)];
      pane.activeTermId = next?.id ?? null;
      const worker = this.chiefs.workerOfTerm(termId);
      const page = pane.docs.find((d) => d.kind === "request" && d.path === worker?.request.key);
      pane.activeDocId ??= page?.id ?? (next ? null : (pane.docs.at(-1)?.id ?? null));
      if (next && pane.activeDocId === null) next.unread = false;
    }
    this.settleEmptied(pane);
    this.onchange();
  }

  /** リポジトリのタブは、押したときと同じ worktree を出す（選んでいた worktree が消えていれば、メインの worktree） */
  private dropSource(dragged: DragSource): DragSource {
    if (dragged.kind !== "worktree" || !dragged.tab) return dragged;
    const repo = this.find(dragged.repoId);
    return repo ? { ...dragged, path: this.landingPath(repo) } : dragged;
  }

  /**
   * 区画のどこに落とすと、実際にはどの区画のどこに入るか。真ん中でも、別の worktree のものを動いているターミナルのある
   * 区画に落とすときは、区画を入れ替えずに区画を足す（{@link splitsFor}。入れ替えると、それまでのターミナルが裏に回って
   * 消えたように見えるため）。足す場所は区画の形で決める（{@link placeFor}）。区画そのものを真ん中に落としたときは、
   * 2 つの区画を入れ替える（center のまま返す）。ドラッグ中の枠もこれで出す（落とす前に、どこに入るかが見えるように）
   */
  dropZone(paneId: number, zone: Zone, dragged: DragSource): { paneId: number; zone: Zone } | null {
    const target = this.pane(paneId);
    if (zone !== "center" || !target || dragged.kind === "pane") return { paneId, zone };
    const source = this.dropSource(dragged);
    const found = source.kind === "term" ? this.termById(source.termId) : null;
    const repo = found ? found.repo : source.kind === "worktree" ? this.find(source.repoId) : undefined;
    const path = found ? found.group.path : source.kind === "worktree" ? source.path : undefined;
    if (!repo || path === undefined || (target.repoId === repo.id && target.path === path)) return { paneId, zone };
    // ターミナルは自分で動くので、フォルダがなくても区画は空にならない
    const splits = found ? this.termsIn(target).some((t) => !t.exited) : this.splitsFor(target, repo, path);
    if (!splits) return { paneId, zone };
    const place = this.placeFor(paneId);
    return { paneId: place.paneId, zone: place.side };
  }

  /**
   * ドラッグしたものを区画に落とす。端なら区画を分け、真ん中ならその区画に出す（区画を足すときは {@link dropZone}）。
   * 区画そのものなら、端ならその区画の隣に移し、真ん中なら 2 つの区画を入れ替える
   */
  drop(hovered: number, dropped: Zone, dragged: DragSource) {
    if (!this.layout) return;
    const tab = dragged.kind === "worktree" && dragged.tab ? this.find(dragged.repoId) : undefined;
    if (tab && this.afterStatus(tab, () => this.drop(hovered, dropped, dragged))) return;
    const place = this.dropZone(hovered, dropped, dragged);
    if (!place) return;
    const { paneId, zone } = place;
    const target = this.pane(paneId);
    if (!target) return;
    if (dragged.kind === "pane") {
      if (dragged.paneId === paneId || !this.pane(dragged.paneId)) return;
      this.restoreLayout();
      this.layout =
        zone === "center"
          ? swapPanes(this.layout, dragged.paneId, paneId)
          : movePane(this.layout, dragged.paneId, paneId, zone);
      this.focusPane(dragged.paneId);
      this.onchange();
      return;
    }
    const source = this.dropSource(dragged);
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
      } else if (source.kind === "worktree" && (target.repoId !== source.repoId || target.path !== source.path)) {
        // リポジトリのタブを、そのリポジトリの消えた worktree の区画に落としたときは、押したときと同じくファイルのタブを残す
        const repo = this.find(source.repoId);
        if (source.tab && repo && this.isStale(repo, target)) this.showKeepingDocs(target, source.repoId, source.path);
        else this.show(target, source.repoId, source.path, "ifNone");
      }
      this.focusPane(target.id);
    } else {
      const from = source.kind === "term" ? this.termById(source.termId) : null;
      const repoId = from ? from.repo.id : source.kind === "worktree" ? source.repoId : null;
      const path = from ? from.group.path : source.kind === "worktree" ? source.path : null;
      if (repoId == null || path == null) return;
      const created = this.newPane(repoId, path);
      this.layout = insertPane(this.layout, paneId, zone, created.id);
      if (from) {
        // 区画の最後のターミナルを自分の区画の端に落としたときは、元の区画に新しいシェルを開いて分割にする（区画を足す
        // 場所が別の区画に替わったときは、元の区画は空になれば閉じる）
        this.moveTerm(from.term, created, hovered);
      } else {
        this.show(created, repoId, path, "ifNone");
      }
      this.focusPane(created.id);
    }
    this.onchange();
  }

  /**
   * ターミナルを落としたときに、足した区画が入る場所（区画を並べる場所の左上から）。hovered はポインターの下の区画、
   * target と side は実際に足す場所（{@link dropZone}）。落としたときと同じく、元の区画が空になって閉じるとき
   * （ポインターの下と別の区画から動かした・フォルダがない）は、足してから閉じた後の並びで求める
   */
  previewTermDrop(termId: number, hovered: number, target: number, side: Side): PaneRect | null {
    const found = this.termById(termId);
    const from = found && this.pane(found.term.pane);
    if (!found || !this.layout) return null;
    const added = -1;
    let layout = insertPane(this.layout, target, side, added);
    const closes =
      from !== undefined &&
      this.termsIn(from).length === 1 &&
      from.docs.length === 0 &&
      (from.id !== hovered || this.missingFolder(found.repo, from.path));
    if (closes && from) layout = removePane(layout, from.id) ?? layout;
    return this.paneRects(layout).get(added) ?? null;
  }

  /**
   * ターミナルを別の区画（同じ worktree を出している）に移す。元の区画が空になれば閉じる。
   * ただし元の区画が keep なら閉じずに新しいシェルを開く（フォルダがなければ開けないので閉じる）
   */
  protected moveTerm(term: TermTab, to: Pane, keep: number | null = null) {
    const from = this.pane(term.pane);
    term.pane = to.id;
    to.activeTermId = term.id;
    to.activeDocId = null;
    term.unread = false;
    if (!from || from === to) return;
    if (from.activeTermId === term.id) from.activeTermId = this.termsIn(from)[0]?.id ?? null;
    if (!this.isEmpty(from)) return;
    const repo = this.find(from.repoId);
    if (from.id === keep && repo && !this.missingFolder(repo, from.path)) this.addTerminal(from.id);
    else this.removePane(from.id);
  }

  setTitle(repoId: number, path: string, termId: number, title: string) {
    const t = this.findTerm(repoId, path, termId);
    if (t) t.title = title.trim();
  }

  /** seen は、終わった知らせを見たことにしただけの更新。CLI が終わった後にも届くので、動いている印にはしない */
  setStatus(repoId: number, path: string, termId: number, status: AgentStatus | null, seen = false) {
    const t = this.findTerm(repoId, path, termId);
    if (!t) return;
    const before = t.status?.state;
    t.status = status;
    if (status && !seen) t.agent = true;
    if (status?.state === "working" && before !== "working") t.draft = false;
    // 名乗った CLI を覚える（手で起動した CLI でも、前回の会話を続けられるように。同じシェルで別の CLI に替えたら替える）
    // 知らない名前なら、どの CLI でもないとする（問い合わせで claude とみなしたままにしない。{@link markStatusQuery}）
    const cli = status?.app ? agentCliOfApp(status.app) : t.cli;
    if (cli !== t.cli) {
      t.cli = cli;
      this.onchange();
    }
    // 状態を知らせてきたら、前回の会話を続けた CLI が動き出している
    if (status && t.resumeFrom !== null) this.settleResumed(t);
    if (status) this.dropOffer(t);
    // 入力待ち・エラー・完了に変わったら、見ていなければ知らせる（同じ状態のままなら知らせ直さない）
    if (status && ALERT_STATES.has(status.state) && status.state !== before) this.backend.alertUnseen();
  }

  /**
   * 中のプログラムが、状態の知らせに対応しているか問い合わせてきた。エージェントが動き出したものとして扱う。
   *
   * Claude Code は続けて端末の種類（DA1）も問い合わせ、その答えが先に届くと知らせを送ってこない。DA1 には ConPTY が
   * 画面より先に答えうるので、知らせを待たずに claude とみなす。opencode と agy も問い合わせるが、DA1 の答えの順に
   * よらず名乗るので、{@link setStatus} で替える
   */
  markStatusQuery(repoId: number, path: string, termId: number) {
    const t = this.findTerm(repoId, path, termId);
    // 終わる直前の問い合わせが、終わった後に届くことがある（出力は後から解かれる）
    if (!t || t.exited) return;
    t.agent = true;
    t.cli = "claude";
    // 前回の会話を続けて開いたものは、問い合わせた後で会話を開けずに終わることがあるので、ここでは動き出したと決めない
    // （{@link setTermDistro} で、しばらく終わらなければ決める）
    this.dropOffer(t);
    this.onchange();
  }

  /** このターミナルでエージェントが動き出したので、「前回の会話を続ける」を出すのをやめる */
  private dropOffer(t: TermTab) {
    // 押した後（pending）のものは、開いたターミナルが動き出したか・開けなかったかで決める。終わったターミナルの案内は、
    // 続けられずに戻したものなので、遅れて届いた知らせでは消さない
    if (!t.resume || t.resume.pending || t.exited) return;
    t.resume = null;
    this.onchange();
  }

  /**
   * 前回の会話を続けてエージェントを起動する。開き直したシェルには打ち込まず（中で別のプログラムが動いていたり、
   * コマンドを打ちかけていたりすると、その入力を確定してしまうため）、続きから起動するコマンドで新しいターミナルを開く。
   * 元のシェルに何も入力していないか、もう終わっていれば、同じタブの位置で置き換える（入力していれば、していた作業を
   * 失わないように残し、同じ区画に足す）。前回同じ worktree で同じ CLI を複数動かしていたら、会話を選ぶ画面を開く
   */
  resumeAgent(termId: number) {
    const found = this.termById(termId);
    const resume = found?.term.resume;
    if (!found || !resume || resume.pending) return;
    const command = resumeCommand(resume.cli, resume.several);
    if (command === null) return;
    const name = AGENT_NAMES[resume.cli];
    const pane = this.pane(found.term.pane);
    // 開けたときだけ進める（フォルダが消えていたときなどは案内を残す）
    const opened = pane
      ? this.addTerminal(pane.id, command, name)
      : this.runInTerminal(found.repo.id, found.group.path, command, name);
    if (!opened) return;
    if (pane) this.focusPane(pane.id);
    // 新しいターミナルが動き出したと分かるまで、元の案内は隠して残す（アプリを閉じても保存され、開けなければ戻す）
    const addedId = this.focusedPane?.activeTermId;
    const added = addedId != null ? this.termById(addedId)?.term : undefined;
    resume.pending = true;
    if (added && added !== found.term) {
      if (pane && (found.term.exited || !found.term.touched)) this.replaceTerm(found.group, found.term, added);
      else added.resumeFrom = found.term.id;
    }
    this.onchange();
  }

  /** ターミナルを、その worktree のタブの先頭に置く */
  protected putFirst(termId: number) {
    const group = this.termById(termId)?.group;
    const term = group?.terms.find((t) => t.id === termId);
    if (group && term) group.terms = [term, ...group.terms.filter((t) => t !== term)];
  }

  /** from を閉じ、同じ区画に開いた to をその位置に置く。案内も to に引き継ぐ（動き出す前に終わったら、to に戻す） */
  private replaceTerm(group: TermGroup, from: TermTab, to: TermTab) {
    to.resume = from.resume;
    to.resumeFrom = to.id;
    this.openWaiters.delete(from.id);
    const rest = group.terms.filter((t) => t.id !== to.id);
    group.terms = rest.map((t) => (t.id === from.id ? to : t));
  }

  /** ターミナルに、利用者が何か入力した・貼った */
  markTouched(repoId: number, path: string, termId: number) {
    const t = this.findTerm(repoId, path, termId);
    if (t) t.touched = true;
  }

  /** 前回の会話を続けて開いたターミナルが、動き出す前に終わった・閉じられたので、元の案内を戻す */
  private restoreResume(t: TermTab) {
    const origin = t.resumeFrom !== null ? this.termById(t.resumeFrom) : undefined;
    t.resumeFrom = null;
    if (origin?.term.resume?.pending) {
      origin.term.resume.pending = false;
      this.onchange();
    }
  }

  /** 前回の会話を続けて開いたターミナルが動き出したので、元の案内を消す */
  private settleResumed(t: TermTab) {
    const origin = t.resumeFrom !== null ? this.termById(t.resumeFrom) : undefined;
    t.resumeFrom = null;
    if (origin?.term.resume?.pending) {
      origin.term.resume = null;
      this.onchange();
    }
  }

  /** 「前回の会話を続ける」を出さないようにする */
  dismissResume(termId: number) {
    const found = this.termById(termId);
    if (!found) return;
    found.term.resume = null;
    this.onchange();
  }

  /** ターミナルが表から外れた */
  markHidden(repoId: number, path: string, termId: number) {
    const t = this.findTerm(repoId, path, termId);
    if (t) t.hidden += 1;
  }

  /** シェルを開いた。ディストリビューションを覚え、エージェントの依頼のメモがあれば書く */
  setTermDistro(repoId: number, path: string, termId: number, distro: string | null) {
    const t = this.findTerm(repoId, path, termId);
    const repo = this.find(repoId);
    if (!t || !repo) return;
    const changed = t.distro !== distro;
    t.distro = distro;
    // 前回の会話を続けて開いたターミナルは、シェルを開いてしばらく終わらなければ動き出したとみなす（wsl.exe は開いた後で
    // 作業場所を開けずに終わることがあるので、開いただけでは決めない）
    if (t.resumeFrom !== null) {
      const tab = t;
      const id = tab.id;
      setTimeout(() => {
        // 閉じた・終わったターミナルでは決めない（閉じたときに案内は戻してある）
        const still = this.termById(id)?.term;
        if (still && !still.exited) this.settleResumed(still);
      }, SETTLE_MS);
    }
    // 動いているディストリビューションも保存する（前回の会話を続ける案内に使う）
    if (changed) this.onchange();
    const note = t.note;
    t.note = null;
    if (note) this.writeAgentNote(repo, note, distro);
    // wsl.exe は開いた後で作業場所を開けずに終わることがあるので、しばらく終わらなければ開いたとみなす
    // （終わったら markExited で忘れるので呼ばない）
    if (this.openWaiters.has(t.id)) {
      const id = t.id;
      setTimeout(() => {
        const waiter = this.openWaiters.get(id);
        this.openWaiters.delete(id);
        waiter?.();
      }, SETTLE_MS);
    }
  }

  /** シェルのプロンプトに戻った。CLI が終わっているので、指示の送り先ではシェルとして扱う（貼った文がコマンドとして読まれるため） */
  markPrompt(repoId: number, path: string, termId: number) {
    const t = this.findTerm(repoId, path, termId);
    if (t) t.agent = false;
  }

  markExited(repoId: number, path: string, termId: number) {
    const t = this.findTerm(repoId, path, termId);
    if (!t) return;
    t.exited = true;
    t.agent = false;
    this.openWaiters.delete(t.id);
    // 前回の会話を続けようとして、動き出す前に終わったら、元の案内を戻す
    this.restoreResume(t);
  }

  /**
   * 出力があった（間引いて呼ばれる）。at は最後の出力を受け取った時刻、hidden は見えていない間に受け取った出力が
   * あったか。時刻を記録し、見えていない間の出力で、今も見えていなければ「新しい出力」の印を付ける
   */
  markOutput(repoId: number, path: string, termId: number, at = Date.now(), hidden = true) {
    const t = this.findTerm(repoId, path, termId);
    if (!t) return;
    t.lastOutput = at;
    if (hidden && !t.unread && !this.visible(t)) t.unread = true;
  }

  /**
   * 依頼文を渡してエージェントを起動する（{@link runInTerminal}）。タブには CLI の名前を出す。note はシェルが開いたら書く
   * worktree のメモ。起動できたら true
   */
  startAgent(
    repoId: number,
    path: string,
    cli: AgentCli,
    command: string,
    note: AgentNote | null = null,
    distro: string | null = null,
    onopen: (() => void) | null = null,
  ): boolean {
    return this.runInTerminal(repoId, path, command, AGENT_NAMES[cli], note, distro, onopen);
  }

  /**
   * worktree の新しいターミナルでコマンドを動かす。その worktree を出している区画にターミナルがあればそこに、
   * なければ下に区画を足して開く。
   * 起動プリセットと同じく、プロンプトを出す前にシェルの引数として実行する（シェルに打ち込むと、エージェントが
   * 画面を描くまでの間、長いコマンドが見えてしまう）。タブには `name` を出す。
   * ターミナルを開けたら true（フォルダがないときなどは false。呼び出し元は、そのときに成功を知らせない）。
   * onopen はシェルが開いてしばらく終わらなかったときに呼ぶ（開けずに終わったら呼ばない）
   */
  runInTerminal(
    repoId: number,
    path: string,
    command: string,
    name: string,
    note: AgentNote | null = null,
    distro: string | null = null,
    onopen: (() => void) | null = null,
  ): boolean {
    const focused = this.focusedPane;
    const repo = this.find(repoId);
    if (!repo || !focused || !this.layout) return false;
    // フォルダがなければ、区画を足す前に止める
    if (this.refuseMissing(repo, path)) return false;
    // Windows のコマンドラインに入らない長さなら、開く前に止める（開いてから起動に失敗しないように）
    if (!fitsCommandLine(command)) {
      this.notify(tr("依頼が長すぎて CLI を起動できません。分けて送るか、ターミナルに貼ってください"), true);
      return false;
    }
    const showing = this.panes.filter((p) => p.repoId === repoId && p.path === path);
    let pane =
      [focused, ...showing].find((p) => showing.includes(p) && this.termsIn(p).length > 0) ??
      (showing.includes(focused) && focused.docs.length === 0 ? focused : undefined);
    if (!pane) {
      pane = this.newPane(repoId, path);
      this.insertNear(focused.id, pane);
      this.show(pane, repoId, path, "never");
    }
    if (!this.addTerminal(pane.id, command, name, distro)) return false;
    const opened = this.termsIn(pane).find((t) => t.id === pane.activeTermId);
    if (opened && note) opened.note = this.numberNote(repoId, note);
    if (opened && onopen) this.openWaiters.set(opened.id, onopen);
    this.focusPane(pane.id);
    return true;
  }
}
