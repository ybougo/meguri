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
  type AgentCli,
  type LineRef,
} from "$lib/domain/agent";
import type { TermTab, Pane, TermGroup, Repo, AgentNote } from "./types";
import { WorkspacePanes } from "./panes";
import { newId } from "./ids";

/** 前回の会話を続けて開いたターミナルが、シェルを開いてからこれだけ終わらなければ、動き出したとみなす */
const RESUME_SETTLE_MS = 15_000;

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

  /** ターミナルの入力欄に文を貼り、そのターミナルに移る（Enter は押さない。確かめてから利用者が送る）。貼れたら true */
  pasteToTerminal(termId: number, text: string): boolean {
    const found = this.termById(termId);
    if (!found || found.term.exited) {
      this.notify(tr("送り先のターミナルが閉じています"), true);
      return false;
    }
    found.term.paste = { id: newId(), text };
    this.bringTerminal(found);
    return true;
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

  /** 選んだ行への指示をためる（変更の一覧から、後でまとめて送る） */
  queueReview(repoId: number, worktree: string, ref: LineRef, comment: string) {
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

  setStatus(repoId: number, path: string, termId: number, status: AgentStatus | null) {
    const t = this.findTerm(repoId, path, termId);
    if (!t) return;
    const before = t.status?.state;
    t.status = status;
    if (status) t.agent = true;
    // 名乗った CLI を覚える（手で起動した CLI でも、前回の会話を続けられるように。同じシェルで別の CLI に替えたら替える）
    const cli = agentCliOfApp(status?.app ?? null);
    if (cli) t.cli = cli;
    // 状態を知らせてきたら、前回の会話を続けた CLI が動き出している
    if (status && t.resumeFrom !== null) this.settleResumed(t);
    // 入力待ち・エラー・完了に変わったら、見ていなければ知らせる（同じ状態のままなら知らせ直さない）
    if (status && ALERT_STATES.has(status.state) && status.state !== before) this.backend.alertUnseen();
  }

  /**
   * 前回の会話を続けてエージェントを起動する。開き直したシェルには打ち込まず（中で別のプログラムが動いていたり、
   * コマンドを打ちかけていたりすると、その入力を確定してしまうため）、同じ区画に新しいターミナルを開いて、続きから
   * 起動するコマンドで CLI を動かす。前回同じ worktree で同じ CLI を複数動かしていたら、会話を選ぶ画面を開く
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
    if (added && added !== found.term) added.resumeFrom = found.term.id;
    resume.pending = true;
    this.onchange();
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
      }, RESUME_SETTLE_MS);
    }
    // 動いているディストリビューションも保存する（前回の会話を続ける案内に使う）
    if (changed) this.onchange();
    const note = t.note;
    t.note = null;
    if (note) this.writeAgentNote(repo, note, distro);
  }

  markExited(repoId: number, path: string, termId: number) {
    const t = this.findTerm(repoId, path, termId);
    if (!t) return;
    t.exited = true;
    t.agent = false;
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
  ): boolean {
    return this.runInTerminal(repoId, path, command, AGENT_NAMES[cli], note, distro);
  }

  /**
   * worktree の新しいターミナルでコマンドを動かす。その worktree を出している区画にターミナルがあればそこに、
   * なければ下に区画を足して開く。
   * 起動プリセットと同じく、プロンプトを出す前にシェルの引数として実行する（シェルに打ち込むと、エージェントが
   * 画面を描くまでの間、長いコマンドが見えてしまう）。タブには `name` を出す。
   * ターミナルを開けたら true（フォルダがないときなどは false。呼び出し元は、そのときに成功を知らせない）
   */
  runInTerminal(
    repoId: number,
    path: string,
    command: string,
    name: string,
    note: AgentNote | null = null,
    distro: string | null = null,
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
    this.focusPane(pane.id);
    return true;
  }
}
