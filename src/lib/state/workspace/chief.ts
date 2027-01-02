import { tr } from "$lib/i18n/i18n.svelte";
import { AGENT_NAMES, agentCommand, conversationArgs, countsTokens, type AgentCli } from "$lib/domain/agent";
import { inputState, type AgentStatus } from "$lib/domain/agentStatus";
import {
  boxFor,
  chiefGuide,
  chiefFiles,
  CHIEF_ID,
  chiefOptions,
  chiefPrompt,
  chiefReviewRequest,
  chiefScript,
  exposedIn,
  followUpPrompt,
  followUpTask,
  forChief,
  ownsRun,
  parsePlan,
  repoList,
  roleLabel,
  ruleFiles,
  workerId,
  workerPrompt,
  workerTask,
  type Plan,
} from "$lib/domain/chief";
import type { ChiefMessage, ChiefState } from "$lib/ipc/chief";
import type { RepoStatus } from "$lib/ipc/git";
import {
  isUnseen,
  type Chief,
  type ChiefRequest,
  type ChiefNote,
  type ChiefWorker,
  type ReportState,
} from "./chiefs.svelte";
import { errorLine } from "./labels";
import { newId } from "./ids";
import { WorkspaceRepoActions } from "./repoActions";
import type { Repo, TermTab } from "./types";

/** 知らせを置いてから、チーフが自分で読んだと見なすまでの時間（読んでいない数は、少し遅れて届く） */
const NOTICE_READ_MS = 10_000;
/** 知らせを受け取れなかったときに、もう一度試すまでの時間 */
const RETRY_MS = 5_000;

/** 承認した場所と CLI。同じパスが別のリポジトリの worktree になったときと、別の CLI を足すときは、もう一度確認する */
function approval(worker: Plan["workers"][number]): string {
  return `${worker.repo}\0${worker.worktree}\0${worker.cli}`;
}

const REPORT_STATES: readonly ReportState[] = ["done", "failed", "question"];

/** 作業を終えていない（準備中・作業中・答えを待っている） */
function isActive(worker: ChiefWorker): boolean {
  return worker.phase === "preparing" || worker.phase === "running" || worker.phase === "question";
}

/**
 * チーフ（利用者の窓口になるエージェント）と、チーフが分けた作業の担当。作業案を利用者が確認してから、担当をそれぞれの
 * worktree のターミナルで起動し、報告を受け取ってチーフに渡す
 */
export abstract class WorkspaceChief extends WorkspaceRepoActions {
  /** 起動している最中（続けて押しても 2 つ起動しないように） */
  private starting = false;
  private countingUsage = false;
  /** 使ったトークン数が変わったはずで、まだ取り直していない */
  private usageStale = false;
  /** 覚えた会話の ID を、まだ記録に残していない */
  private sessionLearned = false;
  /** チーフを終わらせた回数（起動の用意をしている間に終わらせたら、起動しない） */
  protected ends = 0;
  /** 動いているチーフに頼んだレビューのうち、作業案がまだ届いていないもの */
  private askedReviews: { key: string; onplan: () => void }[] = [];
  /** チーフへの知らせを書いている最中のもの（同じ知らせを 2 度書かないように） */
  private readonly writing = new Map<string, Promise<void>>();

  /**
   * worktree で作業を終えていない担当のいる、ほかのワークスペースの名前（いなければ null）。Workspaces が入れる
   */
  workerElsewhere: (distro: string, worktree: string) => string | null = () => null;

  /** このワークスペースのチーフが、作業を終えていない担当を worktree に割り当てているか */
  hasWorker(distro: string, worktree: string): boolean {
    const chief = this.chiefs.current;
    if (!chief || this.chiefDistro(chief) !== distro) return false;
    return chief.requests.some((r) => r.workers.some((w) => w.worktree === worktree && isActive(w)));
  }

  private chiefDistro(chief: Chief): string {
    return chief.distro ?? this.defaultDistro ?? "";
  }

  /** チーフのターミナル（終わった・閉じたものなら undefined） */
  chiefTerm(): TermTab | undefined {
    const id = this.chiefs.current?.termId;
    const term = id != null ? this.termById(id)?.term : undefined;
    return term && !term.exited ? term : undefined;
  }

  /** リポジトリの作業を頼めるチーフのターミナル（動いていない・別のディストリビューションなら undefined） */
  chiefTermFor(repoId: number): TermTab | undefined {
    const chief = this.chiefs.current;
    return chief && this.distroName(repoId) === this.chiefDistro(chief) ? this.chiefTerm() : undefined;
  }

  /** チーフが担当を割り当てられるリポジトリ（git のもので、チーフと同じディストリビューション） */
  private chiefRepos(distro: string): Repo[] {
    return this.list.filter((r) => r.status?.kind === "repo" && this.distroName(r.id) === distro);
  }

  private repoPaths(distro: string): string[] {
    return [...new Set(this.chiefRepos(distro).map((r) => this.mainPath(r)))];
  }

  /** 担当のターミナル（閉じたなら undefined） */
  workerTerm(worker: ChiefWorker): TermTab | undefined {
    return worker.termId !== null ? this.termById(worker.termId)?.term : undefined;
  }

  /**
   * リポジトリのメインの worktree でチーフを起動する（作業は、ワークスペースのほかのリポジトリにも頼める）。すでに動いていればそこに移る。終わっていれば、依頼と担当を引き継いで起動し直す。
   * request は一緒に頼むこと（なければ空）。onopen は、起動してシェルが開いたら呼ぶ（すでに動いていれば呼ばない）。頼めたら true。
   * 同じ CLI で前の会話が分かれば、その続きから開く（fresh なら新しい会話にする）
   */
  async startChief(
    repoId: number,
    cli: AgentCli,
    request = "",
    onopen: (() => void) | null = null,
    fresh = false,
  ): Promise<boolean> {
    let repo = this.find(repoId);
    if (!repo || this.starting) return false;
    if (this.refuseOtherDistro(repoId)) return false;
    if (this.chiefTerm()) return this.sayToChief(request);
    this.starting = true;
    const { ends } = this;
    try {
      // 前のチーフの記録を読めないまま新しく始めて、消してしまわないように
      if (this.chiefs.previous && !(await this.loadPrevious())) return false;
      if (this.ends !== ends || this.find(repoId) !== repo) return false;
      if (this.refuseOtherDistro(repoId)) return false;
      const known = this.chiefs.current;
      // 前の会話は、動かしていた場所でないと開けない CLI がある
      const home = known && this.chiefHome(known);
      const resume = home && !fresh && known.cli === cli ? conversationArgs(cli, known.session) : null;
      if (home && resume !== null) repo = home;
      const place = repo.id;
      const id = known?.id ?? crypto.randomUUID();
      // 担当もチーフも、受け渡しのフォルダのあるディストリビューションで動かす
      const distro = known ? known.distro : this.distroName(repoId) || null;
      const path = this.mainPath(repo);
      // 起動するリポジトリを先頭にする
      const repos = [...new Set([path, ...this.repoPaths(this.distroName(place))])];
      const box = await this.backend.chief.open(distro, id, repos);
      const own = boxFor(cli, box, CHIEF_ID);
      const guide = chiefGuide(own, repos, cli);
      await this.backend.chief.write(distro, id, chiefFiles(box, guide));
      // 用意している間に、リポジトリかワークスペースを閉じたら起動しない。フォルダは、残っているチーフのものなら消さない
      if (this.find(place) !== repo || this.ends !== ends) {
        if (this.chiefs.current?.id !== id) void this.backend.chief.close(distro, id).catch(() => {});
        return false;
      }
      const prompt = resume === null ? chiefPrompt(cli, own, request) : request;
      const options = { ...chiefOptions(cli, own, CHIEF_ID, repos.slice(1)), resume: resume ?? undefined };
      const command = `${agentCommand(cli, prompt, options)}; exit`;
      if (!this.runInTerminal(place, path, command, tr("チーフ"), null, distro, onopen)) return false;
      const termId = this.focusedPane?.activeTermId ?? null;
      // 先に開いていたターミナルに埋もれないように、左端に置く（固定はしない）
      if (termId !== null) this.putFirst(termId);
      if (known) {
        const session = resume === null ? null : known.session;
        // 前のチーフに伝えていなかった知らせは、続けるチーフに読んで続けるよう頼む。開き直した後は、受け渡しのフォルダが
        // 片付けられていて読んだか分からないことがあるので、頼み残しがあれば引き継ぎを読むよう頼む
        const left = known.dormant ? known.wakeAt !== null : this.wakeUnread(known);
        const wakeAt = known.wakeAt === null ? null : Date.now();
        Object.assign(known, { repoId: place, known: repos, box, cli, guide, termId, wakeAt });
        Object.assign(known, { session, cwd: path, resuming: resume !== null, dormant: false });
        if (known.requests.length > 0) await this.handOver(known, resume !== null, left);
        return true;
      }
      const chief = this.chiefs.set({
        id,
        repoId: place,
        distro,
        known: repos,
        box,
        cli,
        guide,
        termId,
        session: null,
        cwd: path,
        conversations: [],
        usage: {},
        resuming: false,
        dormant: false,
        acked: [],
        requests: [],
        unread: 0,
        notes: [],
        wakeAt: null,
        error: "",
        workerSeq: 0,
        noteSeq: 0,
        wakeSeq: 0,
      });
      this.onchange();
      void this.receive(chief);
      return true;
    } catch (e) {
      this.notifyError(tr("チーフを起動できません"), e);
      return false;
    } finally {
      this.starting = false;
    }
  }

  /** 前の会話を開くリポジトリ（会話を始めた場所でないと開けない CLI がある）。閉じていれば undefined */
  private chiefHome(chief: Chief): Repo | undefined {
    return this.list.find((r) => this.keepsChief(chief, r) && this.mainPath(r) === chief.cwd);
  }

  /** 止まっているチーフの、前の会話の続きを開けるか */
  resumesChief(): boolean {
    const chief = this.chiefs.current;
    return chief !== null && conversationArgs(chief.cli, chief.session) !== null && this.chiefHome(chief) !== undefined;
  }

  /** 開き直した後、受け渡しのフォルダを使えるようにする。できなければ投げる */
  protected abstract prepareBox(chief: Chief): Promise<void>;

  /** 今の依頼の記録を残す。残せたら true */
  protected persistChief(): Promise<boolean> {
    return Promise.resolve(true);
  }

  /** 前に開いていたときのチーフの記録を、まだなら読む。読めなければ false */
  protected loadPrevious(): Promise<boolean> {
    return Promise.resolve(true);
  }

  /** チーフと別のディストリビューションのリポジトリなら、頼めないことを知らせて true（パスが通じないため） */
  private refuseOtherDistro(repoId: number): boolean {
    const chief = this.chiefs.current;
    if (!chief || this.distroName(repoId) === this.chiefDistro(chief)) return false;
    this.notify(
      tr("チーフは別のディストリビューション（{0}）のリポジトリを担当しています", this.chiefDistro(chief)),
      true,
    );
    return true;
  }

  private exposedReason(script: string, place: string): string {
    return tr(
      "{0} の中に、確認なしで動かす Meguri のスクリプト（{1}）があり、書き換えられるので使えません",
      place,
      script,
    );
  }

  /** 作業を頼めるリポジトリが増減したら、チーフに伝える */
  private async tellRepos(chief: Chief) {
    const repos = this.repoPaths(this.chiefDistro(chief));
    const same = repos.length === chief.known.length && repos.every((p) => chief.known.includes(p));
    // 開き直した直後など、まだ 1 つも分からないときは伝えない
    if (same || repos.length === 0) return;
    chief.known = repos;
    await this.tellChief(
      chief,
      `${tr("ワークスペースのリポジトリが変わりました。作業できるのは次のものです。")}\n${repoList(repos)}`,
    );
  }

  /** 起動し直したチーフに、今の依頼と担当を引き継ぐ。resumed なら前の会話の続きで、left（頼み残し）があるときだけ読んで続けるよう頼む */
  private handOver(chief: Chief, resumed: boolean, left: boolean) {
    const lines = chief.requests.map((r) => {
      const workers = r.workers.map((w) => `  - ${w.name}（${roleLabel(w.role)}・${w.phase}）: ${w.worktree}`);
      const state = r.summary !== null ? tr("終わった") : r.plan ? tr("作業案の確認待ち") : tr("進行中");
      return [`- ${r.key}: ${r.title}（${state}）`, ...workers].join("\n");
    });
    const workers = chief.requests.flatMap((request) => request.workers.map((worker) => ({ request, worker })));
    const head = resumed ? tr("前の会話の続きです。今の依頼と担当:") : tr("前のチーフのセッションから引き継ぐ依頼:");
    if (workers.some(({ worker }) => worker.phase === "interrupted")) {
      lines.push(
        tr(
          "interrupted の担当は、Meguri を閉じたので途中で止まっています。利用者が Meguri の画面で動かすと続きから進みます。",
        ),
      );
    }
    const waiting = workers.filter(({ worker }) => worker.create && worker.phase === "preparing");
    return this.tellChief(
      chief,
      `${head}\n${lines.join("\n")}`,
      waiting.map(({ request, worker }) => this.createLine(chief, request, worker)),
      !resumed || left,
    );
  }

  /** 知らせを受け取り続ける（チーフがいる間） */
  protected async receive(chief: Chief) {
    let done: string[] = [];
    let failures = 0;
    while (this.chiefs.current?.id === chief.id) {
      try {
        const poll = await this.backend.chief.poll(chief.distro, chief.id, done, chief.unread);
        if (this.chiefs.current?.id !== chief.id) return;
        chief.unread = poll.unread;
        chief.error = "";
        failures = 0;
        // 前の問い合わせで消せていなかったもの（途中で失敗したとき）は、もう一度扱わない
        const handled = new Set(chief.acked);
        // 古い状態を見て作業中の担当に送らないように、状態を先に反映する。追加の指示で次の実行回にする前に、今の回の報告を扱う
        const told = poll.states.filter((s) => !handled.has(s.name)).map((s) => this.receiveState(chief, s));
        // 会話の ID は、次の実行回に進む前に、その回のものとして覚える
        const order = (kind: string) => ["session", "report"].indexOf(kind) >>> 0;
        for (const message of [...poll.messages].sort((x, y) => order(x.kind) - order(y.kind))) {
          if (!handled.has(message.name)) await this.handle(chief, message);
          handled.add(message.name);
          chief.acked = [...handled];
        }
        // チーフへの知らせは、下の nudge で送る
        for (const worker of new Set(told)) if (worker) void this.deliver(chief, worker.request, worker.worker);
        done = [...poll.messages, ...poll.states].map((m) => m.name);
        chief.acked = done;
        // 記録に残すまで、CLI の知らせを消さない（その前に落ちても、開き直したときに受け取り直せるように）
        const saved = (poll.messages.length === 0 && !this.sessionLearned) || (await this.persistChief());
        if (saved) this.sessionLearned = false;
        else done = [];
        if (this.usageStale) void this.refreshUsage();
        await this.tellRepos(chief);
        await this.flushNotes(chief);
        this.nudge(chief, true);
        if (!saved) await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      } catch (e) {
        // wsl.exe が一時的に返らないだけなら、次の問い合わせで受け取れる（知らせは受け取るまで残る）ので、続いたときだけ出す
        if (++failures > 1) chief.error = errorLine(e);
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      }
    }
  }

  /** 知らせ 1 件を扱う。使えない知らせは、理由をチーフに返す */
  private async handle(chief: Chief, message: ChiefMessage) {
    try {
      const refusal = await this.accept(chief, message);
      if (refusal) await this.tellChief(chief, tr("Meguri は {0} を受け付けませんでした: {1}", message.kind, refusal));
    } catch (e) {
      this.notifyError(tr("チーフの知らせを扱えません"), e);
    }
  }

  /** hook が知らせた状態を覚え、担当のものならその担当を返す。OSC 7501 で知らせてくるなら、そちらに従う */
  private receiveState(chief: Chief, { who, state, session }: ChiefState) {
    this.receiveSession(chief, who, session, true);
    if (state !== "idle" && state !== "working") return;
    const found =
      who === CHIEF_ID
        ? null
        : chief.requests
            .flatMap((request) => request.workers.map((worker) => ({ request, worker })))
            .find(({ worker }) => worker.runs.some((r) => r.id === who));
    const termId = who === CHIEF_ID ? chief.termId : found?.worker.termId;
    const term = termId != null ? this.termById(termId)?.term : undefined;
    if (!term || term.exited) return;
    const before = term.hookState;
    term.hookState = state;
    if (term.status) return;
    if (state === "working" && before !== "working") {
      term.draft = false;
      if (found) found.worker.handed = [];
    }
    return found;
  }

  /**
   * 会話の ID を覚える（担当は、いちばん新しい実行回のものだけ）。trusted は、エージェントの書けないフォルダに置かれた hook の
   * 知らせ。エージェントが自分で置いた知らせは、hook のある claude では使わず、ほかの CLI でも覚えたものは変えない
   */
  private receiveSession(chief: Chief, who: string, session: string, trusted: boolean) {
    if (!session) return;
    const target = who === CHIEF_ID ? chief : this.chiefs.run(chief, who)?.worker;
    if (!target || ("runs" in target && target.runs.at(-1)?.id !== who)) return;
    if (!trusted) {
      if ((target.cli ?? chief.cli) === "claude") return;
      if (target.session !== null) {
        target.resuming = false;
        return;
      }
      const workers = chief.requests.flatMap((r) => r.workers);
      if ([chief, ...workers].some((o) => o !== target && o.conversations.some((c) => c.id === session))) return;
    }
    target.session = session;
    target.resuming = false;
    const cli = target.cli ?? chief.cli;
    if (!target.conversations.some((c) => c.id === session)) {
      target.conversations.push({ cli, id: session });
      this.sessionLearned = true;
      this.usageStale = true;
    }
  }

  /** チーフと担当の会話で使ったトークン数を取り直す（取れなければ前のまま） */
  async refreshUsage() {
    const chief = this.chiefs.current;
    this.usageStale = true;
    // 数えている間に頼まれたら、終わってから数え直す
    if (!chief || this.countingUsage) return;
    this.usageStale = false;
    const all = [chief, ...chief.requests.flatMap((r) => r.workers)].flatMap((c) => c.conversations);
    const known = all.filter((c) => countsTokens(c.cli) && conversationArgs(c.cli, c.id) !== null);
    if (known.length === 0) return;
    this.countingUsage = true;
    try {
      const found = await this.backend.chief.usage(
        chief.distro,
        known.map(({ cli, id }) => ({ cli, id })),
      );
      for (const { id, input, cached, output } of found) chief.usage[id] = { input, cached, output };
    } catch {
      // 目安なので、失敗しても知らせない（次の報告か、依頼を開いたときに取り直す）
    } finally {
      this.countingUsage = false;
    }
    if (this.usageStale) await this.refreshUsage();
  }

  private async accept(chief: Chief, { name, from, kind, a, b, body }: ChiefMessage): Promise<string | null> {
    // 担当は、自分の実行回の会話と報告だけを知らせられる（チーフやほかの担当を名乗って、起動や指示をさせないように）
    const allowed =
      from === CHIEF_ID
        ? kind !== "report" && (kind !== "session" || a === CHIEF_ID)
        : (kind === "report" || kind === "session") && ownsRun(from, a);
    if (!allowed) return null;
    if (kind === "session") {
      this.receiveSession(chief, a, b, false);
      return null;
    }
    if (kind === "plan") return this.receivePlan(chief, body);
    // 記録に入れるのと同時に扱い終えたことにする（渡している途中で閉じても、開き直して二度扱わないように）
    if (kind === "report" || kind === "message") chief.acked.push(name);
    if (kind === "report") return this.receiveReport(chief, a, b, body);
    const request = this.chiefs.request(chief, a);
    if (!request) return tr("知らない依頼です: {0}", a);
    if (kind === "ask") {
      request.question = body;
      this.backend.alertUnseen();
      return null;
    }
    if (kind === "finish") {
      request.summary = body;
      request.question = null;
      request.seen = false;
      this.backend.alertUnseen();
      this.usageStale = true;
      return null;
    }
    const worker = request.workers.find((w) => w.name === b);
    if (!worker) return tr("承認した担当に {0} はいません", b);
    if (kind === "ready") return this.receiveReady(chief, request, worker);
    if (kind === "message") {
      if (worker.phase === "preparing") return tr("担当 {0} はまだ起動していません", b);
      worker.queued.push(body);
      if (chief.dormant) this.holdStopped(worker);
      const result = await this.deliver(chief, request, worker);
      await this.tellChief(
        chief,
        result === "sent"
          ? tr("担当 {0} に追加の指示を渡しました。", b)
          : result === "pasted"
            ? tr("担当 {0} の入力欄に追加の指示を貼りました。利用者が送るのを待っています。", b)
            : this.keptStopped(worker)
              ? tr(
                  "担当 {0} は利用者が止めたので、追加の指示を預かりました。利用者が Meguri の画面で渡し直すまで届きません。",
                  b,
                )
              : worker.held > 0
                ? tr(
                    "担当 {0} は起動できていないので、追加の指示を預かりました。利用者が Meguri の画面で渡し直すまで届きません。",
                    b,
                  )
                : tr("担当 {0} への追加の指示を預かりました。今の作業が終わったら渡します。", b),
      );
      return null;
    }
    return tr("知らない種類です");
  }

  /** 作業案を受け取る。承認済みの worktree だけなら起動し、そうでなければ利用者の確認を待つ */
  private async receivePlan(chief: Chief, body: string): Promise<string | null> {
    const plan = parsePlan(body);
    if (typeof plan === "string") return plan;
    // 出し直したので、調べている間に前の案を承認できないように取り下げる
    const before = this.chiefs.request(chief, plan.request);
    const shown = before?.plan ?? null;
    if (before) before.plan = null;
    const refusal = await this.checkPlan(chief, plan);
    if (refusal) {
      if (before) before.plan ??= shown;
      return refusal;
    }
    const arrived = this.askedReviews.filter((r) => r.key === plan.request);
    this.askedReviews = this.askedReviews.filter((r) => !arrived.includes(r));
    for (const { onplan } of arrived) onplan();
    let request = this.chiefs.request(chief, plan.request);
    if (
      !chief.dormant &&
      request?.workers.length &&
      plan.workers.every((w) => request?.approved.includes(approval(w)))
    ) {
      request.summary = null;
      await this.startWorkers(chief, request, plan, tr("承認済みの worktree の中なので、確認なしで進めます。"));
      return null;
    }
    if (!request) {
      chief.requests.push({
        key: plan.request,
        title: plan.title,
        goal: plan.goal,
        plan: null,
        approved: [],
        workers: [],
        question: null,
        summary: null,
        seen: true,
      });
      request = chief.requests[chief.requests.length - 1];
    }
    request.plan = { ...plan, id: newId() };
    request.summary = null;
    this.backend.alertUnseen();
    return null;
  }

  /** 作業案の担当の名前と worktree が使えるか。使えなければ理由 */
  private async checkPlan(chief: Chief, plan: Plan): Promise<string | null> {
    // チーフが作ったばかりの worktree も見えるように取り直す
    const distro = this.chiefDistro(chief);
    await Promise.all(this.chiefRepos(distro).map((r) => this.refresh(r.id)));
    const taken = this.chiefs.request(chief, plan.request)?.workers ?? [];
    const again = plan.workers.find((w) => taken.some((t) => t.name === w.name));
    if (again) return tr("担当 {0} はもういます。追加の指示は message で渡してください", again.name);
    for (const w of plan.workers) {
      // 確認に出した CLI で起動する（承認の後に、チーフを別の CLI で起動し直しても変わらないように）
      w.cli ??= chief.cli;
      const found = this.repoOfWorktree(distro, w.worktree);
      if (found) {
        w.create = false;
        w.repo = this.mainPath(found);
        // 確認の画面には、案に書かれたものではなく今の branch を出す
        const { status } = found;
        const at = status?.kind === "repo" ? status.worktrees.find((t) => t.path === w.worktree) : undefined;
        w.branch = at?.branch ?? null;
      } else {
        if (!w.create) {
          return tr("worktree が一覧にありません（新しく作るなら create を true にする）: {0}", w.worktree);
        }
        const paths = this.repoPaths(distro);
        // 1 つしかなければ、書いていなくても決まる
        w.repo ??= paths.length === 1 ? paths[0] : null;
        if (w.repo === null || !paths.includes(w.repo)) {
          return tr("担当 {0} の repo に、worktree を作るリポジトリを書いてください: {1}", w.name, paths.join("・"));
        }
      }
      const exposed = exposedIn(chief.box, [w.worktree]);
      if (exposed !== null) return this.exposedReason(chief.box.script, exposed);
      const occupied = this.occupied(distro, w.worktree);
      if (occupied !== null) return occupied;
    }
    return null;
  }

  /** ほかのワークスペースの担当が作業している worktree なら、使えない理由 */
  private occupied(distro: string, worktree: string): string | null {
    const name = this.workerElsewhere(distro, worktree);
    if (name === null) return null;
    return tr("worktree {0} では、ワークスペース「{1}」のチーフの担当が作業しています", worktree, name);
  }

  /** 使える worktree のあるリポジトリ */
  private repoOfWorktree(distro: string, path: string): Repo | undefined {
    return this.chiefRepos(distro).find(
      ({ status }) =>
        status?.kind === "repo" && status.worktrees.some((w) => w.path === path && !w.bare && !w.prunable),
    );
  }

  /** 担当の worktree のあるリポジトリ（閉じたなら undefined） */
  private workerRepo(chief: Chief, worker: ChiefWorker): Repo | undefined {
    return this.chiefRepos(this.chiefDistro(chief)).find((r) => this.mainPath(r) === worker.repo);
  }

  /** 担当の worktree が、承認したリポジトリのものか */
  private isWorktreeOf(chief: Chief, worker: ChiefWorker): boolean {
    const found = this.repoOfWorktree(this.chiefDistro(chief), worker.worktree);
    return found !== undefined && this.mainPath(found) === worker.repo;
  }

  /** 作業案を承認する。planId は画面に出していた作業案（出し直されていたら承認しない） */
  async approvePlan(key: string, planId: number) {
    const chief = this.chiefs.current;
    const request = chief && this.chiefs.request(chief, key);
    const plan = request?.plan;
    if (!chief || !request || !plan || plan.id !== planId) return;
    request.plan = null;
    request.title = plan.title;
    request.goal = plan.goal;
    for (const w of plan.workers) if (!request.approved.includes(approval(w))) request.approved.push(approval(w));
    await this.startWorkers(chief, request, plan, tr("利用者が作業案を承認しました。"), true);
  }

  /** 作業案を差し戻す。comment は直してほしいこと（なければ空） */
  async rejectPlan(key: string, planId: number, comment: string) {
    const chief = this.chiefs.current;
    const request = chief && this.chiefs.request(chief, key);
    if (!chief || !request || request.plan?.id !== planId) return;
    request.plan = null;
    if (request.workers.length === 0) chief.requests = chief.requests.filter((r) => r.key !== key);
    const why = comment.trim()
      ? tr("利用者の言葉: {0}", comment.trim())
      : tr("直してほしいことを利用者に尋ねてください。");
    await this.tellChief(chief, `${tr("利用者が依頼 {0} の作業案を差し戻しました。", key)}\n${why}`, [], true);
  }

  /** 作業案の担当を加え、worktree のあるものを起動する。lead はチーフへの知らせの頭 */
  private async startWorkers(chief: Chief, request: ChiefRequest, plan: Plan, lead: string, wake = false) {
    // 起動を待つ間に届いた案でも名前の重なりが分かるように、先に全員を加える
    const added = plan.workers.map((w) => {
      request.workers.push({
        ...w,
        seq: ++chief.workerSeq,
        phase: "preparing",
        problem: "",
        runs: [],
        termId: null,
        seen: true,
        queued: [],
        handed: [],
        held: 0,
        stopped: false,
        delivering: false,
        sending: [],
        sendingHeld: 0,
        session: null,
        conversations: [],
        resuming: false,
      });
      return request.workers[request.workers.length - 1];
    });
    for (const w of added) if (!w.create) await this.launchFirst(chief, request, w);
    // 知らせは、みな起動し終えてから今の状態で書く（起動を待つ間に利用者が止めた担当の worktree を作らせないように）
    const waiting = added.filter((w) => w.create && w.phase === "preparing");
    const lines = added
      .filter((w) => !waiting.includes(w))
      .map((w) =>
        w.problem ? tr("- {0}: 起動できませんでした（{1}）", w.name, w.problem) : tr("- {0}: 起動しました", w.name),
      );
    await this.tellChief(
      chief,
      [`${lead}（${request.key}）`, ...lines].join("\n"),
      waiting.map((w) => this.createLine(chief, request, w)),
      wake,
    );
  }

  /** 担当の worktree を作り、作ったら知らせるよう頼む行 */
  private createLine(chief: Chief, request: ChiefRequest, w: ChiefWorker): ChiefNote["creates"][number] {
    const ready = `${chiefScript(boxFor(chief.cli, chief.box, CHIEF_ID))} ready ${request.key} ${w.name}`;
    return {
      seq: w.seq,
      line: tr("- {0}: worktree {1} を作り、`{2}` で知らせてください", w.name, w.worktree, ready),
    };
  }

  /** 起動し直すときに続きから開く会話（失敗を報告して終わった担当は、新しい会話でやり直す）。なければ null */
  resumableArgs(worker: ChiefWorker): string | null {
    const last = worker.runs.at(-1)?.reports.at(-1);
    const gaveUp = worker.phase === "failed" && last?.state === "failed";
    return gaveUp || worker.cli === null ? null : conversationArgs(worker.cli, worker.session);
  }

  private async receiveReady(chief: Chief, request: ChiefRequest, worker: ChiefWorker): Promise<string | null> {
    if (worker.phase !== "preparing" || !worker.create) return tr("担当 {0} はもう起動しています", worker.name);
    const repo = this.workerRepo(chief, worker);
    if (repo) await this.refresh(repo.id);
    if (!this.isWorktreeOf(chief, worker)) {
      return tr("worktree がまだ一覧にありません: {0}", worker.worktree);
    }
    if (chief.dormant) {
      // 開き直しただけでは起動せず、利用者が動かすのを待つ
      worker.phase = "interrupted";
      worker.stopped = true;
      return null;
    }
    await this.launchFirst(chief, request, worker);
    if (worker.problem) return worker.problem;
    await this.tellChief(chief, tr("担当 {0} を起動しました。", worker.name));
    return null;
  }

  /**
   * 担当を最初に起動する。順番を待つ間に利用者が止めた・起動し直していたら何もしない。終わるまで delivering にし、起動し直しと
   * 重ならないようにする（同じ依頼文を書き合ったり、同じ担当を 2 つ動かしたりしないように）
   */
  private async launchFirst(chief: Chief, request: ChiefRequest, worker: ChiefWorker) {
    if (worker.phase !== "preparing" || worker.delivering) return;
    worker.delivering = true;
    try {
      await this.launch(chief, request, worker);
    } finally {
      worker.delivering = false;
    }
  }

  /** 担当を、その worktree の裏のターミナルで起動する（利用者が見ている区画は動かさない）。起動できたら true */
  private async launch(
    chief: Chief,
    request: ChiefRequest,
    worker: ChiefWorker,
    followUps: string[] = [],
    /** 用意している間に、頼むことが済んでいたら true（起動しない） */
    settled: () => boolean = () => false,
  ): Promise<boolean> {
    const who = workerId(worker.seq);
    const run = `${who}-r${worker.runs.length + 1}`;
    const cli = worker.cli ?? chief.cli;
    const resume = this.resumableArgs(worker);
    const again = worker.runs.length === 0 ? null : resume === null ? "new" : "resumed";
    try {
      if (chief.dormant) await this.prepareBox(chief);
      const task = workerTask(boxFor(cli, chief.box, who), run, request, worker, followUps, again);
      await this.backend.chief.write(chief.distro, chief.id, [
        ...ruleFiles(chief.box, who),
        { name: `${who}/tasks/${run}`, text: task },
      ]);
    } catch (e) {
      this.failWorker(worker, errorLine(e));
      return false;
    }
    // 承認した後に、同じパスが別のリポジトリの worktree になっていないかを、その場所で確かめる（元のリポジトリの一覧には、
    // 使い直された後も登録が残ることがある）
    let actual: RepoStatus;
    try {
      actual = await this.backend.repoStatus(chief.distro, worker.worktree);
    } catch (e) {
      this.failWorker(worker, tr("worktree を確かめられないので、起動しません: {0}", errorLine(e)));
      return false;
    }
    // 用意している間に、利用者が止めた・依頼を片付けたら起動しない（リポジトリは、閉じてすぐ開き直していることがある）
    if (worker.stopped) return false;
    if (this.chiefs.current?.id !== chief.id || !request.workers.includes(worker)) return false;
    if (!chief.requests.includes(request) || settled()) return false;
    const box = boxFor(cli, chief.box, who);
    const options = { ...chiefOptions(cli, box, run), resume: resume ?? undefined };
    const command = `${agentCommand(cli, workerPrompt(cli, box, run, request.title), options)}; exit`;
    const name = `${worker.name}（${AGENT_NAMES[cli]}）`;
    const repo = this.placeOf(chief, worker, actual);
    if (typeof repo === "string") {
      this.failWorker(worker, repo);
      return false;
    }
    // 確認を待つ間に、ほかのワークスペースの担当が始めていることがある
    const occupied = this.occupied(this.chiefDistro(chief), worker.worktree);
    if (occupied !== null) {
      this.failWorker(worker, occupied);
      return false;
    }
    const termId = this.runInBackground(repo.id, worker.worktree, command, name, chief.distro);
    if (termId === null) {
      this.failWorker(worker, tr("worktree のフォルダがないので、ターミナルを開けません"));
      return false;
    }
    worker.runs.push({ id: run, followUps: [...followUps], reports: [] });
    worker.termId = termId;
    worker.phase = "running";
    worker.problem = "";
    worker.stopped = false;
    if (resume === null) worker.session = null;
    worker.resuming = resume !== null;
    return true;
  }

  /** 担当を動かすリポジトリ。actual は worktree の場所で確かめた今の状態で、承認したものと違えば理由の文 */
  private placeOf(chief: Chief, worker: ChiefWorker, actual: RepoStatus): Repo | string {
    const repo = this.workerRepo(chief, worker);
    if (!repo) return tr("リポジトリを閉じているので、起動できません: {0}", worker.repo ?? worker.worktree);
    // 消した worktree の場所に普通のフォルダがあると、git は外側の worktree を答えるので、ルートかも見る
    const same =
      actual.kind === "repo" &&
      repo.status?.kind === "repo" &&
      actual.toplevel === worker.worktree &&
      actual.common_dir === repo.status.common_dir;
    if (same && this.isWorktreeOf(chief, worker)) return repo;
    return tr("worktree がリポジトリ {0} の一覧にありません", worker.repo ?? "");
  }

  /** 担当の最後の会話を開く引数。ターミナルが残っている・これから動かす・渡していない指示があるなら null */
  private pastConversation(worker: ChiefWorker): string | null {
    const ended = this.workerTerm(worker)?.exited ?? true;
    if (!ended || isActive(worker) || worker.delivering || worker.queued.length > 0) return null;
    return worker.cli === null ? null : conversationArgs(worker.cli, worker.session);
  }

  /** 担当の終わった会話を「会話を開く」で開けるか */
  canOpenConversation(worker: ChiefWorker): boolean {
    return this.pastConversation(worker) !== null;
  }

  /**
   * 担当の終わった会話を、その worktree のターミナルで開いて移る。何も頼まず、担当の状態と報告も変えず、チーフにも知らせない。
   * 後から届いた追加の指示は、開いた会話に渡す
   */
  async openConversation(key: string, name: string) {
    const chief = this.chiefs.current;
    const request = chief && this.chiefs.request(chief, key);
    const worker = request?.workers.find((w) => w.name === name);
    const cli = worker?.cli;
    const resume = worker ? this.pastConversation(worker) : null;
    const run = worker?.runs.at(-1);
    if (!chief || !request || !worker || !cli || resume === null || !run) return;
    // 開いている間に届いた指示で、同じ会話をもう 1 つ起動しないように
    worker.delivering = true;
    try {
      if (chief.dormant) await this.prepareBox(chief);
      const actual = await this.backend.repoStatus(chief.distro, worker.worktree);
      if (this.chiefs.current?.id !== chief.id || !chief.requests.includes(request)) return;
      const repo = this.placeOf(chief, worker, actual);
      if (typeof repo === "string") return this.notify(repo, true);
      const who = workerId(worker.seq);
      // 使わない間に片付けられていても、CLI が始まる前に受け渡しのフォルダがあるようにする
      await this.backend.chief.write(chief.distro, chief.id, ruleFiles(chief.box, who));
      if (this.chiefs.current?.id !== chief.id || !chief.requests.includes(request)) return;
      const box = boxFor(cli, chief.box, who);
      const command = `${agentCommand(cli, "", { ...chiefOptions(cli, box, run.id), resume })}; exit`;
      const title = `${worker.name}（${AGENT_NAMES[cli]}）`;
      const termId = this.runInBackground(repo.id, worker.worktree, command, title, chief.distro);
      if (termId === null) return this.notify(tr("worktree のフォルダがないので、ターミナルを開けません"), true);
      worker.termId = termId;
      this.showWorker(key, name);
    } catch (e) {
      this.notifyError(tr("担当の会話を開けません"), e);
    } finally {
      worker.delivering = false;
      void this.deliver(chief, request, worker);
    }
  }

  private failWorker(worker: ChiefWorker, problem: string) {
    worker.phase = "failed";
    worker.problem = problem;
    worker.seen = false;
  }

  /** 担当の報告を、その実行回に記録する。いちばん新しい実行回のものなら、担当の状態にする */
  private async receiveReport(chief: Chief, runId: string, state: string, text: string): Promise<string | null> {
    const found = this.chiefs.run(chief, runId);
    const reported = REPORT_STATES.find((s) => s === state);
    if (!found || !reported) return tr("知らない実行回の報告です: {0}", runId);
    const { request, worker, run } = found;
    const late = worker.runs[worker.runs.length - 1] !== run;
    run.reports.push({ state: reported, text, late });
    if (!late) {
      worker.handed = [];
      // 戻した指示の実行回から報告が届いたので、渡っていた（同じ作業を 2 度させない）
      worker.queued.splice(0, worker.held);
      worker.held = 0;
      worker.sending.splice(0, worker.sendingHeld);
      worker.sendingHeld = 0;
      // Meguri を閉じる直前に終わっていた。止めたままにする指示がなければ、続きを頼めるようにする
      if (worker.phase === "interrupted" && worker.queued.length === 0) worker.stopped = false;
      worker.phase = reported;
      worker.problem = "";
      // 答える先がもうないので、起動し直せるようにする（質問は報告の記録で読める）
      if (reported === "question" && (this.workerTerm(worker)?.exited ?? true)) {
        this.failWorker(worker, tr("答えを待つ前に、担当のセッションが終わりました"));
      }
      worker.seen = false;
      this.backend.alertUnseen();
    }
    const head = `[${request.key} / ${worker.name}（${roleLabel(worker.role)}） / ${runId} / ${reported}]`;
    const note = late ? `\n${tr("（前の実行回から遅れて届いた報告です。今の状態には使わないでください）")}` : "";
    await this.tellChief(chief, `${head}${note}\n${text}`, [], true);
    this.usageStale = true;
    await this.deliver(chief, request, worker);
    return null;
  }

  /**
   * 利用者が止めたので、追加の指示を渡さずに預かるか。止めたものを裏で起動し直さないためなので、利用者が会話を開いていれば渡す
   */
  private keptStopped(worker: ChiefWorker): boolean {
    return worker.stopped && (this.workerTerm(worker)?.exited ?? true);
  }

  /** 入力を自動で送ってよいか: CLI が指示を待っていて（承認や質問の答えにならないように）、打ちかけの文がない */
  private acceptsInput(term: TermTab): boolean {
    const state = inputState(term.status, term.hookState);
    return !term.exited && !term.draft && term.paste === null && (state === "idle" || state === "done");
  }

  /**
   * 預かっている追加の指示を担当に渡す。動いているセッションには指示を待っているときだけ渡し（そうでなければ預かったまま）、
   * セッションが終わっていれば起動し直す。force なら、入力欄に貼って利用者に任せる。sent は渡した、pasted は貼っただけで
   * 送っていない、queued は預かったまま
   */
  private async deliver(
    chief: Chief,
    request: ChiefRequest,
    worker: ChiefWorker,
    force = false,
  ): Promise<"sent" | "pasted" | "queued"> {
    if (worker.queued.length === 0 || worker.delivering || worker.phase === "preparing") return "queued";
    const term = this.workerTerm(worker);
    const alive = term !== undefined && !term.exited;
    if ((worker.held > 0 || this.keptStopped(worker)) && !force) return "queued";
    if (alive && !force && !this.acceptsInput(term)) return "queued";
    worker.delivering = true;
    // 渡している間に届いた指示や報告と混ざらないように、先に取り出す。渡せなければ戻す
    const messages = worker.queued.splice(0);
    worker.sending = [...messages];
    const { held, stopped } = worker;
    worker.sendingHeld = held;
    worker.held = 0;
    worker.stopped = false;
    const previous = worker.runs[worker.runs.length - 1];
    const reports = previous?.reports.length ?? 0;
    // 待っている間に前の実行回の報告が届いたら、保留していた指示は渡っていた（同じ作業を 2 度させない）
    const settled = () => held > 0 && previous.reports.length > reports;
    let handed = false;
    try {
      if (!alive) {
        // 起動できなければ、指示は預かったままにする
        if (await this.launch(chief, request, worker, messages, settled)) {
          worker.handed.push(...messages);
          worker.sending = [];
          worker.sendingHeld = 0;
          handed = true;
          return "sent";
        }
        if (!settled()) return "queued";
      } else {
        const who = workerId(worker.seq);
        const run = `${who}-r${worker.runs.length + 1}`;
        const cli = worker.cli ?? chief.cli;
        const box = boxFor(cli, chief.box, who);
        const text = followUpTask(box, run, messages.join("\n\n"));
        await this.backend.chief.write(chief.distro, chief.id, [{ name: `${who}/tasks/${run}`, text }]);
        // 書いている間に、利用者が打ち始めた・別の作業が始まったら、次の機会に渡す
        const ended = term.exited || this.workerTerm(worker) === undefined;
        if (!ended && !force && !this.acceptsInput(term)) return "queued";
        if (!ended) {
          // 貼った後は入力欄に残るので、送れなくても預かったものからは外す（同じ指示を 2 度貼らないように）
          worker.runs.push({ id: run, followUps: [...messages], reports: [] });
          worker.handed.push(...messages);
          worker.sending = [];
          worker.sendingHeld = 0;
          handed = true;
          worker.phase = "running";
          worker.problem = "";
          worker.seen = true;
          const prompt = followUpPrompt(cli, box, run, request.title);
          if (force) {
            this.pasteToTerminal(term.id, prompt);
            return "pasted";
          }
          if (await this.submitToTerminal(term.id, prompt)) return "sent";
          this.notify(tr("担当 {0} の入力欄に追加の指示を貼りました。Enter で送れます", worker.name), true);
          return "pasted";
        }
      }
    } catch (e) {
      this.notifyError(tr("担当に追加の指示を渡せません"), e);
      return "queued";
    } finally {
      if (!handed) {
        worker.stopped ||= stopped;
        const kept = settled() ? 0 : held;
        if (settled()) messages.splice(0, held);
        // 待っている間に担当が終わって戻された指示（先に渡したもの）の後ろに戻し、その保留も保つ
        const restored = worker.held;
        worker.queued.splice(restored, 0, ...messages);
        worker.held = restored + kept;
        worker.sending = [];
        worker.sendingHeld = 0;
      }
      worker.delivering = false;
    }
    // 書いている間にセッションが終わった・保留していた指示が済んだので、残りがあれば起動し直して渡す
    return this.deliver(chief, request, worker);
  }

  /** 担当を「もう一度動かす」で起動し直せるか（失敗か中断で、セッションも終わっている。預かった指示があれば、それを渡して起動する） */
  canRetry(worker: ChiefWorker): boolean {
    const ended = this.workerTerm(worker)?.exited ?? true;
    return (
      (worker.phase === "failed" || worker.phase === "interrupted") &&
      ended &&
      !worker.delivering &&
      worker.queued.length === 0
    );
  }

  /** 失敗した担当を、同じ依頼文と最後に渡した追加の指示で起動し直し、チーフに知らせる */
  async retryWorker(key: string, name: string) {
    const chief = this.chiefs.current;
    const request = chief && this.chiefs.request(chief, key);
    const worker = request?.workers.find((w) => w.name === name);
    if (!chief || !request || !worker || !this.canRetry(worker)) return;
    // 起動している間に届いた指示で、もう 1 つ起動しないように
    worker.delivering = true;
    const { stopped, phase } = worker;
    worker.stopped = false;
    const previous = worker.runs[worker.runs.length - 1];
    const reports = previous?.reports.length ?? 0;
    // 用意している間に前の実行回の報告が届いて、失敗でなくなったら起動しない
    const settled = () => worker.phase !== phase || (previous?.reports.length ?? 0) > reports;
    try {
      if (await this.launch(chief, request, worker, previous?.followUps ?? [], settled)) {
        worker.seen = true;
        await this.tellChief(chief, tr("利用者が担当 {0} を起動し直しました。（{1}）", name, key));
      } else worker.stopped ||= stopped;
    } finally {
      worker.delivering = false;
    }
    await this.deliver(chief, request, worker);
  }

  /** 自動で渡せない追加の指示を、担当の入力欄に貼る（利用者が確かめて Enter を押す） */
  async pasteQueued(key: string, name: string) {
    const chief = this.chiefs.current;
    const request = chief && this.chiefs.request(chief, key);
    const worker = request?.workers.find((w) => w.name === name);
    if (chief && request && worker) await this.deliver(chief, request, worker, true);
  }

  /**
   * チーフに知らせを置く（チーフが inbox で読む。会話の入力欄には入れない）。書けなければ残し、後で試し直す。wake なら読んで
   * 続けるよう頼む（書いている間に閉じても頼み忘れないように、知らせと一緒に記録に入れる）
   */
  private async tellChief(chief: Chief, text: string, creates: ChiefNote["creates"] = [], wake = false) {
    chief.notes.push({ name: `inbox/${String(++chief.noteSeq).padStart(6, "0")}`, text, creates });
    if (wake) this.wake(chief);
    try {
      await this.flushNotes(chief);
    } catch (e) {
      this.notifyError(tr("チーフに知らせを渡せません（後で試し直します）"), e);
    }
  }

  /** 最後に置いた知らせを、読んで続けるよう頼む */
  private wake(chief: Chief) {
    chief.wakeAt = Date.now();
    chief.wakeSeq = chief.noteSeq;
  }

  /** 読んで続けてほしい知らせを、チーフがまだ読んでいないか（チーフはまとめて読むので、読んでいないのは最後の unread 件） */
  private wakeUnread(chief: Chief): boolean {
    return chief.wakeAt !== null && chief.wakeSeq > chief.noteSeq - chief.notes.length - chief.unread;
  }

  /** 知らせの今の文（worktree を作る指示は、起動を待っている担当のものだけ） */
  private noteText(chief: Chief, note: ChiefNote): string {
    const workers = chief.requests.flatMap((r) => r.workers);
    const wanted = note.creates.filter(({ seq }) =>
      workers.some((w) => w.seq === seq && w.phase === "preparing" && !w.stopped),
    );
    return [note.text, ...wanted.map((c) => c.line)].join("\n");
  }

  /** まだ書けていない知らせを書く */
  private flushNotes(chief: Chief): Promise<void> {
    const running = this.writing.get(chief.id);
    if (running) return running;
    const run = (async () => {
      while (chief.notes.length > 0) {
        const batch = [...chief.notes];
        const files = batch.map((n) => ({ name: `${CHIEF_ID}/${n.name}`, text: this.noteText(chief, n) }));
        await this.backend.chief.write(chief.distro, chief.id, files);
        chief.notes.splice(0, batch.length);
        // チーフが読むのを待つ時間は、書けたときから数える
        if (chief.wakeAt !== null) chief.wakeAt = Date.now();
      }
    })().finally(() => this.writing.delete(chief.id));
    this.writing.set(chief.id, run);
    return run;
  }

  /**
   * 作業案への答えと担当の報告が届いたことを、待つのをやめているチーフに知らせて続きを頼む（自分で読んだなら何もしない）。
   * チーフが作業中か打ちかけの文があれば、指示を待つようになったときに試し直す（その間に届いたものは 1 回にまとまる）。
   * fresh は、読んでいない数を取り直したばかり（古い数で、もう読んだと決めないように）
   */
  private nudge(chief: Chief, fresh = false) {
    if (chief.wakeAt === null || chief.notes.length > 0) return;
    if (!this.wakeUnread(chief)) {
      // 開き直しただけでは、届いていないのを読んだとは決めない（受け渡しのフォルダは長く使わないと消える）
      if (fresh && !chief.dormant && Date.now() - chief.wakeAt > NOTICE_READ_MS) chief.wakeAt = null;
      return;
    }
    const term = this.chiefTerm();
    if (!term || !this.acceptsInput(term)) return;
    const at = chief.wakeAt;
    chief.wakeAt = null;
    // チーフが利用者に尋ねているときに、答えや承認と取り違えないように、利用者の言葉ではないと断る
    void this.submitToTerminal(
      term.id,
      tr(
        "（Meguri の自動の知らせで、利用者の返事ではありません）inbox に知らせ（作業案の確認の結果・担当の報告・引き継ぎ）が届いています。読んで続けてください。担当がみな終わっていれば、結果をまとめてください。",
      ),
    ).then((sent) => {
      // Enter を押せなければ、まだ伝えていない。入力欄が空いたら試し直し、それまでは理由を出す
      if (!sent && chief.wakeAt === null) chief.wakeAt = at;
    });
  }

  /** 届いた知らせをチーフにまだ伝えられない理由（作業中で待っているだけ・伝えるものがないなら null） */
  heldNotice(): string | null {
    const chief = this.chiefs.current;
    const term = this.chiefTerm();
    if (!chief || !term || !this.wakeUnread(chief)) return null;
    const state = inputState(term.status, term.hookState);
    if (state === null) return tr("チーフが指示を待っているか分からないので、届いた知らせを伝えていません。");
    if ((state === "idle" || state === "done") && term.draft && term.paste === null) {
      return tr("チーフの入力欄に文がありそうなので、届いた知らせを伝えていません。送るか Ctrl+C で消すと伝えます。");
    }
    return null;
  }

  /** 届いている報告をまとめるよう、チーフに頼む */
  collectReports() {
    const chief = this.chiefs.current;
    if (!chief) return;
    const asked = this.sayToChief(
      tr("inbox に届いている知らせを読み、必要な引き継ぎを進めて、結果をまとめてください。"),
    );
    // 同じことを自動でもう一度頼まない
    if (asked) chief.wakeAt = null;
  }

  /**
   * チーフのターミナルに文を渡し、見ている差分は出したままチーフを表に出す。指示を待っていればそのまま送り、そうで
   * なければ入力欄に貼る（利用者が Enter を押す）。渡せたら true
   */
  sayToChief(text: string): boolean {
    const term = this.chiefTerm();
    if (!term) {
      this.notify(tr("チーフが動いていません"), true);
      return false;
    }
    const sends = text !== "" && this.acceptsInput(term);
    if (sends) void this.submitToTerminal(term.id, text);
    else if (text) {
      term.paste = { id: newId(), text };
      term.draft = true;
    }
    this.showBeside(term.id);
    if (text && !sends) this.notify(tr("チーフの入力欄に貼りました。Enter で送れます"));
    return true;
  }

  /** 差分・ファイルから、チーフに尋ねる・頼む */
  askChief(repoId: number, worktree: string, text: string): boolean {
    const repo = this.find(repoId);
    return (
      repo !== undefined && !this.refuseOtherDistro(repoId) && this.sayToChief(forChief(repo.path, worktree, text))
    );
  }

  /**
   * worktree の変更のレビューをチーフに頼む（動いていなければ起動する）。rev は比較元のコミット（null なら HEAD）。
   * onarrive は、頼んだことがチーフに届いたら呼ぶ。起動するならシェルが開いたとき、動いていれば頼むときに付けた名前の作業案が
   * 届いたとき（入力欄に貼った文が送られたかは、ターミナルの動きからは確かめられないため）
   */
  async askChiefToReview(
    repoId: number,
    worktree: string,
    rev: string | null,
    extra: string,
    cli: AgentCli,
    onarrive: (() => void) | null = null,
  ): Promise<boolean> {
    const repo = this.find(repoId);
    if (!repo) return false;
    const running = this.chiefTerm() !== undefined;
    const key = `review-${crypto.randomUUID().slice(0, 8)}`;
    const asked = await this.startChief(
      repoId,
      cli,
      chiefReviewRequest(repo.path, worktree, rev, extra, key),
      onarrive,
    );
    if (running && asked && onarrive) this.askedReviews.push({ key, onplan: onarrive });
    return asked;
  }

  /** 入力を待っている担当のターミナルを、見ている依頼の全文を残して隣に出す */
  answerWorker(key: string, name: string) {
    const chief = this.chiefs.current;
    const worker = chief && this.chiefs.request(chief, key)?.workers.find((w) => w.name === name);
    if (!worker) return;
    worker.seen = true;
    if (this.workerTerm(worker) && worker.termId !== null) this.showBeside(worker.termId);
  }

  /** 担当のターミナルに移り、完了・失敗を見たことにする */
  showWorker(key: string, name: string) {
    const chief = this.chiefs.current;
    const worker = chief && this.chiefs.request(chief, key)?.workers.find((w) => w.name === name);
    if (!worker) return;
    worker.seen = true;
    if (this.workerTerm(worker) && worker.termId !== null) this.jumpToTerminal(worker.termId);
  }

  /** 利用者が答えるので、判断待ちの印を消してチーフに移る */
  answerQuestion(key: string) {
    const chief = this.chiefs.current;
    const request = chief && this.chiefs.request(chief, key);
    // チーフが動いていなければ、起動し直してから答えられるよう、質問を残す
    if (request && this.sayToChief("")) request.question = null;
  }

  /** 依頼の全文（まとめと担当の報告）を見た */
  markRequestSeen(key: string) {
    const chief = this.chiefs.current;
    const request = chief && this.chiefs.request(chief, key);
    if (!request) return;
    request.seen = true;
    for (const w of request.workers) if (isUnseen(w)) w.seen = true;
  }

  /** 依頼を一覧から外し、開いているタブも閉じる（動いているターミナルは止めない） */
  dismissRequest(key: string) {
    const chief = this.chiefs.current;
    if (!chief) return;
    chief.requests = chief.requests.filter((r) => r.key !== key);
    const open = this.panes.flatMap((p) => p.docs).filter((d) => d.kind === "request");
    for (const d of open) if (d.path === key) this.closeDoc(d.id);
  }

  override setStatus(repoId: number, path: string, termId: number, status: AgentStatus | null, seen = false) {
    const before = this.termById(termId)?.term.status?.state;
    super.setStatus(repoId, path, termId, status, seen);
    const found = this.chiefs.workerOfTerm(termId);
    const opened = found?.worker ?? (this.chiefs.current?.termId === termId ? this.chiefs.current : null);
    if (opened && status) opened.resuming = false;
    // 承認待ちから戻ったときは前の作業の続きなので、渡した指示が動き出したとは見なさない
    if (found && status?.state === "working" && before !== "working" && before !== "blocked") found.worker.handed = [];
    if (found) void this.deliver(found.chief, found.request, found.worker);
    const chief = this.chiefs.current;
    if (chief?.termId === termId) this.nudge(chief);
  }

  override markExited(repoId: number, path: string, termId: number) {
    super.markExited(repoId, path, termId);
    const found = this.chiefs.workerOfTerm(termId);
    const opened = found?.worker ?? (this.chiefs.current?.termId === termId ? this.chiefs.current : null);
    if (opened?.resuming) {
      // 会話が消されているなどで開けなかった。同じ会話を開き続けないように、次は新しい会話にする
      opened.resuming = false;
      opened.session = null;
      this.notify(tr("前の会話を開けませんでした。もう一度動かすと、新しい会話に引き継ぎます"), true);
    }
    const failed = found?.worker.phase === "running";
    this.workerEnded(termId, tr("報告せずに終わりました"));
    // 利用者が自分で閉じたとき（closeTerminal）は知らせない（止めたものを、チーフが動かし直さないように）
    if (found && failed) this.wake(found.chief);
  }

  /**
   * ターミナルを閉じると止まる・失うもの: 報告がまだの担当・答えを待っている担当と、チーフ（busy は、そうした担当がいる）。
   * なければ null（起動しただけで何も頼んでいないチーフも含む）。resumable は、起動し直すと会話の続きから開ける
   */
  closingStops(termId: number): { kind: "worker" | "chief"; name: string; busy: boolean; resumable: boolean } | null {
    if (this.termById(termId)?.term.exited ?? true) return null;
    const worker = this.chiefs.workerOfTerm(termId)?.worker;
    if (worker) {
      const resumable = this.resumableArgs(worker) !== null;
      return isActive(worker) ? { kind: "worker", name: worker.name, busy: true, resumable } : null;
    }
    const chief = this.chiefs.current;
    if (chief?.termId !== termId) return null;
    if (chief.requests.length === 0 && !this.chiefTerm()?.touched) return null;
    const resumable = conversationArgs(chief.cli, chief.session) !== null;
    return { kind: "chief", name: "", busy: chief.requests.some((r) => r.workers.some(isActive)), resumable };
  }

  /** 閉じると失う依頼があるか（チーフのターミナルを先に閉じていても、一覧には残っている） */
  hasRequests(): boolean {
    return this.chiefs.previous !== null || (this.chiefs.current?.requests.length ?? 0) > 0;
  }

  /** 開いている間、チーフを残すリポジトリか（git でないフォルダには作業を頼めない。まだ分からなければ残す） */
  protected keepsChief(chief: Chief, repo: Repo): boolean {
    return repo.status?.kind !== "not_git" && this.distroName(repo.id) === this.chiefDistro(chief);
  }

  /** リポジトリを閉じると、チーフも終わって依頼を失うか */
  losesRequests(repoId: number): boolean {
    const chief = this.chiefs.current;
    if (!chief || !this.hasRequests()) return false;
    return !this.list.some((r) => r.id !== repoId && this.keepsChief(chief, r));
  }

  override closeTerminal(termId: number) {
    const running = this.termById(termId)?.term.exited === false;
    super.closeTerminal(termId);
    this.workerEnded(termId, tr("報告の前にターミナルを閉じました"), running);
  }

  /**
   * 担当のターミナルが終わった。報告がまだ・答えを待っていたなら失敗にして、チーフに知らせる。stopped は利用者が閉じた（終わって
   * いない担当には、追加の指示を自動では渡さない。止めたものを裏で起動し直さないように）
   */
  private workerEnded(termId: number, problem: string, stopped = false) {
    const found = this.chiefs.workerOfTerm(termId);
    if (!found) return;
    const { chief, request, worker } = found;
    if (stopped) this.holdStopped(worker);
    if (worker.phase === "running" || worker.phase === "question") {
      this.failWorker(worker, problem);
      void this.tellChief(chief, `[${request.key} / ${worker.name} / failed]\n${problem}`);
    }
    if (this.takeBack(worker)) return;
    void this.deliver(chief, request, worker);
  }

  /** 利用者が止めた。終わっていない担当か、渡し終えていない指示があれば、自動では起動し直さない */
  private holdStopped(worker: ChiefWorker) {
    if (isActive(worker) || worker.delivering || worker.queued.length + worker.handed.length > 0) worker.stopped = true;
  }

  /**
   * 渡した指示が動き出す前に終わったら、預かったものに戻して true。開けない場所で起動を繰り返さないよう、渡し直すのは利用者に
   * 任せる
   */
  private takeBack(worker: ChiefWorker): boolean {
    if (worker.handed.length === 0) return false;
    worker.queued.unshift(...worker.handed);
    worker.held = worker.handed.length;
    worker.handed = [];
    return true;
  }

  /** リポジトリを閉じる。中の担当は終わる。チーフは、ほかのリポジトリの依頼があるので残す（ターミナルは起動し直せる） */
  override closeRepo(repoId: number) {
    const chief = this.chiefs.current;
    const repo = this.find(repoId);
    const path = repo && this.mainPath(repo);
    super.closeRepo(repoId);
    if (!chief || !repo) return;
    // 作業を頼めるリポジトリがなくなったら終える（残すと、別のディストリビューションのチーフを起動できない）
    if (!this.list.some((r) => this.keepsChief(chief, r))) {
      this.endChief();
      return;
    }
    // 別のディストリビューションのリポジトリの、同じパスの担当は残す
    if ((repo.distro ?? this.defaultDistro ?? "") !== this.chiefDistro(chief)) return;
    const problem = tr("リポジトリを閉じました");
    for (const request of chief.requests) {
      for (const worker of request.workers.filter((w) => w.repo === path && !this.workerTerm(w))) {
        this.holdStopped(worker);
        this.takeBack(worker);
        if (!isActive(worker)) continue;
        this.failWorker(worker, problem);
        void this.tellChief(chief, `[${request.key} / ${worker.name} / failed]\n${problem}`);
      }
    }
  }

  /** ワークスペースを閉じるとき・リポジトリがなくなったときに、知らせの受け取りをやめて受け渡しのフォルダを片付ける */
  endChief() {
    this.ends++;
    const chief = this.chiefs.current;
    if (!chief) return;
    this.chiefs.clear();
    this.askedReviews = [];
    this.onchange();
    void this.backend.chief.close(chief.distro, chief.id).catch(() => {});
  }
}
