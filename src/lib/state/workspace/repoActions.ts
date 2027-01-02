import { tr } from "$lib/i18n/i18n.svelte";
import type { Change } from "$lib/ipc/files";
import type { Location } from "$lib/ipc/folders";
import type { GitOp, RepoStatus, Stash } from "$lib/ipc/git";
import { paneIds } from "$lib/domain/layout";
import {
  agentCommand,
  codeReviewPrompt,
  commitPrompt,
  conflictPrompt,
  pullRequestPrompt,
  type AgentCli,
} from "$lib/domain/agent";
import { cleanupPrompt, worktreePrompt, type WorktreeRequest } from "$lib/domain/worktree";

/** 片付けを頼む worktree（確かめたときのもの。頼む前に、今の状態と照らし合わせる） */
export interface CleanupTarget {
  path: string;
  branch: string | null;
  head: string | null;
  /** detached HEAD か（branch が null でも、名前を読めなかっただけのものと分けるため） */
  detached: boolean;
  /** ディストリビューションの名前と共通の .git（別のリポジトリと取り違えないように） */
  distro: string;
  commonDir: string;
}
import { discardAllQuestion, discardQuestion, type DiffBase } from "$lib/domain/changes";
import { mapLimit } from "$lib/domain/concurrency";
import { askConfirm } from "$lib/state/confirm.svelte";
import { errorLine, worktreeName } from "./labels";
import { newId } from "./ids";
import type { Repo } from "./types";
import { WorkspaceDocuments } from "./documents";
import { repoRoots } from "./status";

/** 終わった操作の結果を一覧の行に出しておく時間 */
const RESULT_MS = 5_000;

/**
 * まとめて破棄するとき、1 回の WSL のコマンドで扱うファイルの数。wsl.exe の起動に時間がかかるのでまとめ、進み具合を
 * 出せて、取りやめたら残りを調べずに済むよう分ける
 */
const DISCARD_CHUNK = 20;
/** 破棄する前に状態を調べるとき、同時に動かす WSL のコマンドの数 */
const PREPARE_LIMIT = 4;

function chunks<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
}

/** リポジトリを開く・閉じる、git の操作（pull・reset・切り替え・stash・破棄など） */
export abstract class WorkspaceRepoActions extends WorkspaceDocuments {
  /**
   * フォルダを開く。同じリポジトリがすでに開いていれば、そのタブの該当する worktree に切り替える。
   * git なら、タブのパスはメインの作業ツリーにする
   */
  async open(loc: Location) {
    const openedAt = (path: string) => this.list.find((r) => this.sameDistro(r.distro, loc.distro) && r.path === path);
    const known = openedAt(loc.path);
    if (known) {
      this.select(known.id);
      return;
    }
    let status: RepoStatus | null = null;
    let error = "";
    const ticket = this.notes.ticket();
    try {
      status = await this.backend.repoStatus(loc.distro, loc.path);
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
        this.setRepoStatus(same, status, ticket);
        // .git の中を開いたときは作業ツリーのルートがないので、今選んでいる worktree のままにする
        this.selectWorktree(same.id, status.toplevel || same.selected);
        return;
      }
    }

    const { path, selected } = repoRoots(status, loc.path);
    // 状態を問い合わせている間に、同じフォルダのタブができていることがある（設定からの開き直しなど）。そのときは足さない
    const added = openedAt(loc.path) ?? openedAt(path);
    if (added) {
      this.selectWorktree(added.id, selected);
      return;
    }
    const repo = this.newRepo(loc.distro, path, selected);
    repo.error = error;
    this.list.push(repo);
    this.setRepoStatus(this.list[this.list.length - 1], status, ticket);
    this.select(repo.id);
    this.onchange();
  }

  /**
   * リポジトリを閉じる。そのリポジトリを出している区画と、ほかの区画に残っているそのリポジトリのファイル・差分のタブも
   * 閉じる（保存していない変更の確認は呼ぶ側で）。フォーカスしていた区画を閉じたら、残った区画に移る
   */
  closeRepo(repoId: number) {
    const i = this.list.findIndex((r) => r.id === repoId);
    if (i < 0) return;
    this.list.splice(i, 1);
    this.forgetRefresh(repoId);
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
    this.leaveVanished();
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
   * 対象の状態を調べて確認し、変更を破棄して HEAD のときに戻す。その変更の差分のタブは閉じる。
   * 成功したら null、失敗したら理由の 1 行
   */
  discard(repoId: number, worktree: string, change: Change): Promise<string | null> {
    return this.discardAll(repoId, worktree, [change]);
  }

  /**
   * 複数のファイルの変更を、1 回の確認でまとめて破棄する（破棄できないもの（conflict・submodule など）は除く）。
   * 確認の前に、すべてのファイルの状態を調べておき、破棄するときにファイルごとに今の状態と照らし合わせる（変わって
   * いたものは破棄せず、残りは続ける）。破棄したファイルの差分のタブは閉じる。すべて破棄できたら null、できなかった
   * ものがあれば理由の 1 行
   */
  async discardAll(
    repoId: number,
    worktree: string,
    changes: readonly Change[],
    /** 一覧のすべてを破棄する（確認の文を「一覧のすべて」にする） */
    all = false,
  ): Promise<string | null> {
    const repo = this.find(repoId);
    const targets = changes.filter((c) => discardQuestion(c) !== null);
    const question = discardAllQuestion(targets, all);
    if (!repo || repo.busy || !question) return null;
    const label = tr(targets.every((c) => c.kind === "U") ? "削除" : "破棄");
    // 変更の一覧と同じディストリビューション（null は WSL の既定）。確認の前後で変えない
    const distro = repo.distro ?? null;
    // 確認はすぐに出し、出している間に対象の状態を調べて覚える（調べ終わるまで待つと、多いときに確認がなかなか
    // 出ない）。調べ終わるまで破棄のボタンは押せない（押した後の変化まで確認したものとして扱わないように）。
    // 調べられなければ確認を閉じ、何も破棄しない。取りやめたら残りは調べない
    let stopped = false;
    const prepared = mapLimit(chunks(targets, DISCARD_CHUNK), PREPARE_LIMIT, (part) => {
      if (stopped) return Promise.reject(new Error("canceled"));
      return this.backend.gitPrepareDiscard(distro, worktree, part);
    });
    // 答える前に調べられなかったこと（確認はそれで閉じる）。答えた後の失敗は、取りやめた後のものなので知らせない
    let answered = false;
    let failure: unknown = null;
    prepared.catch((e: unknown) => {
      if (!answered) failure = e ?? new Error("failed");
    });
    // 選んでいない worktree の変更も一覧に出せるので、そのときはどの worktree のものかを添える
    const where = worktree === repo.selected ? "" : `${tr("worktree「{0}」", worktreeName(repo, worktree))}\n`;
    const ok = await askConfirm(where + question.message, {
      ok: label,
      danger: true,
      details: question.files,
      ready: prepared,
    });
    answered = true;
    if (!ok) {
      stopped = true;
      if (failure === null) return null;
      this.notifyError(tr("破棄できません"), failure);
      return tr("破棄できません: {0}", errorLine(failure));
    }
    const snapshots = (await prepared).flat();
    if (this.find(repoId) !== repo || repo.busy) return null;
    repo.busy = label;
    repo.busyPath = worktree;
    const done = new Set<string>();
    const failures: { path: string; error: unknown }[] = [];
    try {
      for (const [n, part] of chunks(targets, DISCARD_CHUNK).entries()) {
        const from = n * DISCARD_CHUNK;
        // 多いときは時間がかかるので、ステータスバーに進み具合を出す
        if (targets.length > part.length) repo.busy = tr("{0}（{1}/{2}）", label, from, targets.length);
        const errors: unknown[] = await this.backend
          .gitDiscard(distro, worktree, part, snapshots.slice(from, from + part.length))
          .catch((e: unknown) => part.map(() => e ?? new Error("failed")));
        part.forEach((c, i) => {
          if (errors[i] === null) done.add(c.path);
          else failures.push({ path: c.path, error: errors[i] });
        });
      }
    } finally {
      repo.busy = "";
      repo.busyPath = null;
    }
    this.showResult(repo, worktree, label, failures.length === 0);
    for (const pane of [...this.panes]) {
      for (const d of [...pane.docs]) {
        if (d.kind === "diff" && d.repoId === repoId && d.worktree === worktree && done.has(d.path)) {
          this.closeDoc(d.id);
        }
      }
    }
    if (done.size > 0) void this.refresh(repoId);
    if (failures.length > 0) {
      const [failed] = failures;
      const what = targets.length === 1 ? "" : tr("{0} 件を破棄できません。", failures.length);
      this.notifyError(`${what}${tr("破棄できません")}: ${failed.path}`, failed.error);
      return `${what}${tr("破棄できません: {0}", `${failed.path}: ${errorLine(failed.error)}`)}`;
    }
    const doneText = targets.length === 1 ? targets[0].path : tr("{0} 件", targets.length);
    this.notify(`${label === tr("削除") ? tr("削除しました") : tr("変更を破棄しました")}: ${doneText}`);
    return null;
  }

  /** アプリで最後に pop した stash（リポジトリと worktree ごと）。conflict したら git が残すので、AI への依頼文に使う（描き直しには使わない） */
  protected popped = new Map<string, Stash>();

  /** stash を pop する（その worktree で最後に pop したものとして覚える） */
  stashPop(repoId: number, path: string, stash: Stash): Promise<boolean> {
    this.popped.set(`${repoId}\0${path}`, stash);
    return this.runOp(repoId, path, { op: "stash_pop", hash: stash.hash }, "stash pop");
  }

  /**
   * conflict の解決を AI に頼む。その worktree のターミナルを出している区画（フォーカスしている区画を優先）に
   * 新しいターミナルを開き、依頼文を引数にして CLI を起動する。ターミナルの区画がなければ、フォーカスしている区画の下に作る。
   * 起動できたときだけ、頼んだことを知らせる（起動を止めたときの知らせを上書きしないように）
   */
  askToResolve(repoId: number, path: string, files: string[], cli: AgentCli) {
    const repo = this.find(repoId);
    if (!repo) return;
    // pop の conflict なら git が stash を残している（消えていれば、もう pop の conflict ではない）
    const popped = this.popped.get(`${repoId}\0${path}`);
    const kept = repo.status?.kind === "repo" && popped && repo.status.stashes.some((s) => s.hash === popped.hash);
    const command = agentCommand(cli, conflictPrompt(files, kept ? popped : null));

    const note = { path, text: tr("conflict の解決（{0} 件）", files.length), mode: "ifEmpty" } as const;
    if (!this.startAgent(repoId, path, cli, command, note)) return;
    this.notify(tr("{0} に conflict の解決を頼みました（{1} 件）", cli, files.length));
  }

  /**
   * worktree の変更のレビューを AI に頼む。その worktree のターミナルを出している区画に新しいターミナルを開き、依頼文を
   * 引数にして CLI を起動する（{@link askToResolve} と同じ）。base は既定のブランチとの分岐点（null なら HEAD との差）、
   * extra は追加の指示（空なら付けない）。onopen はシェルが開いたときに呼ぶ。起動できたときだけ、頼んだことを知らせて
   * true を返す
   */
  askToReview(
    repoId: number,
    path: string,
    base: DiffBase | null,
    extra: string,
    cli: AgentCli,
    onopen: (() => void) | null = null,
  ): boolean {
    if (!this.find(repoId)) return false;
    const command = agentCommand(cli, codeReviewPrompt(base, extra));
    if (!this.startAgent(repoId, path, cli, command, null, null, onopen)) return false;
    this.notify(tr("{0} に変更のレビューを頼みました", cli));
    return true;
  }

  /**
   * worktree のコミットしていない変更のコミットを AI に頼む（新しいターミナルで CLI を起動して依頼文を渡す）。confirmed は
   * 確認したときの branch と HEAD で、状態を取り直して違えば頼まない（確認している間に切り替えられた branch に
   * コミットさせないように）
   */
  async askToCommit(
    repoId: number,
    path: string,
    confirmed: { branch: string | null; head: string | null },
    extra: string,
    cli: AgentCli,
    onopen: (() => void) | null = null,
  ): Promise<boolean> {
    if (!(await this.unchanged(repoId, path, confirmed))) return false;
    if (!this.startAgent(repoId, path, cli, agentCommand(cli, commitPrompt(confirmed, extra)), null, null, onopen))
      return false;
    this.notify(tr("{0} にコミットを頼みました", cli));
    return true;
  }

  /**
   * worktree の branch の PR の作成を AI に頼む（push して base への PR を作る）。confirmed は確認したときの branch と
   * HEAD で、状態を取り直して違えば頼まない（コミットの依頼と同じ）
   */
  async askToCreatePullRequest(
    repoId: number,
    path: string,
    confirmed: { branch: string | null; head: string | null },
    base: string | null,
    extra: string,
    cli: AgentCli,
    onopen: (() => void) | null = null,
  ): Promise<boolean> {
    if (!(await this.unchanged(repoId, path, confirmed))) return false;
    const command = agentCommand(cli, pullRequestPrompt(confirmed, base, extra));
    if (!this.startAgent(repoId, path, cli, command, null, null, onopen)) return false;
    this.notify(tr("{0} に PR の作成を頼みました", cli));
    return true;
  }

  /**
   * 状態を取り直し、worktree の branch と HEAD が確認したとき（confirmed）のままか。違えば知らせる（確認している間に
   * 切り替えられた branch で、AI に作業させないように）
   */
  private async unchanged(
    repoId: number,
    path: string,
    confirmed: { branch: string | null; head: string | null },
  ): Promise<boolean> {
    const repo = this.find(repoId);
    if (!repo) return false;
    await this.refresh(repoId);
    const now = repo.status?.kind === "repo" ? repo.status.worktrees.find((w) => w.path === path) : undefined;
    if (repo.error || !now || now.branch !== confirmed.branch || now.head !== confirmed.head) {
      this.notify(tr("確認した後に branch か HEAD が変わったので、頼みませんでした"), true);
      return false;
    }
    return true;
  }

  /**
   * worktree の作成と環境構築を AI に頼む。メインの作業ツリーの新しいターミナルで CLI を起動し、依頼文を渡す
   * （アプリは git を動かさない。作った worktree は、状態を取り直すと一覧に出る）。起動できたときだけ、頼んだことを知らせる
   */
  askToCreateWorktree(repoId: number, request: WorktreeRequest, cli: AgentCli) {
    const repo = this.find(repoId);
    if (!repo) return;
    // 作る worktree のメモに、追加の指示（なければ branch 名）を入れる（CLI のシェルが開いたら）。一覧に出るまでは消さない
    const note = { path: request.path, text: request.note.trim() || request.branch, mode: "pending" } as const;
    if (!this.startAgent(repoId, repo.path, cli, agentCommand(cli, worktreePrompt(request)), note)) return;
    this.notify(tr("{0} に worktree の作成を頼みました: {1}", cli, request.path));
  }

  /**
   * worktree の片付け（worktree と branch の削除、DB などの後片付け）を AI に頼む。メインの作業ツリーの新しいターミナルで
   * CLI を起動し、依頼文を渡す（アプリは git を動かさない。消すと戻せないので、変更が残っていれば利用者に確かめるよう
   * 依頼文に書く）。起動できたときだけ、頼んだことを知らせる
   */
  async askToCleanUp(repoId: number, target: CleanupTarget, cli: AgentCli) {
    const repo = this.find(repoId);
    if (!repo || target.path === repo.path) return;
    // 確かめている間の変化を見るため、状態を取り直してから照らし合わせる（作り直された worktree・切り替えた branch・
    // 足したコミット・locked にしたもの・別のディストリビューションのリポジトリを消さないように）
    await this.refresh(repoId);
    // 取り直せなかったら（前の状態のままなので）頼まない
    if (repo.error) {
      this.notify(tr("状態を取り直せないので、片付けを頼みませんでした: {0}", repo.error), true);
      return;
    }
    const status = repo.status?.kind === "repo" ? repo.status : null;
    const now = status?.worktrees.find((w) => w.path === target.path);
    const distro = this.distroName(repoId);
    const same =
      status !== null &&
      target.distro !== "" &&
      now !== undefined &&
      status.common_dir === target.commonDir &&
      distro === target.distro &&
      (!status.distro || status.distro === target.distro) &&
      now.branch === target.branch &&
      now.detached === target.detached &&
      now.head === target.head &&
      !now.locked &&
      !now.prunable &&
      !now.is_main;
    if (!same) {
      this.notify(tr("確かめている間に worktree が変わったので、片付けを頼みませんでした: {0}", target.path), true);
      return;
    }
    // branch に付いているのに名前を読めない（UTF-8 でない）ものは、branch の名前を渡せないので頼まない（detached と
    // 取り違えて、branch を残したまま片付けを頼まないように）
    if (target.branch === null && !target.detached) {
      this.notify(tr("branch の名前を読めない worktree は、片付けを頼めません: {0}", target.path), true);
      return;
    }
    // 起動コマンドでは制御文字と行の区切りを空白にするので、そのような名前では別の worktree・branch を指してしまう
    if (/[\p{Cc}\u2028\u2029]/u.test(`${target.path}${target.branch ?? ""}`)) {
      this.notify(tr("制御文字や改行を含む名前の worktree・branch は、片付けを頼めません: {0}", target.path), true);
      return;
    }
    const command = agentCommand(cli, cleanupPrompt(repo.path, target.path, target.branch, target.head));
    // 確かめたディストリビューションを名前で指して起動する
    if (!this.startAgent(repoId, repo.path, cli, command, null, target.distro)) return;
    this.notify(tr("{0} に worktree の片付けを頼みました: {1}", cli, target.path));
  }

  /** worktree で git の操作をして、結果を知らせる */
  async runOp(repoId: number, path: string, op: GitOp, label: string): Promise<boolean> {
    const repo = this.find(repoId);
    if (!repo || repo.busy) return false;
    repo.busy = label;
    repo.busyPath = path;
    const key = this.noteRepo(repo);
    const run = () => this.backend.repoOp(repo.distro, path, op);
    let ok = false;
    try {
      const out = await (key && op.op === "rename_branch"
        ? this.pins.renameBranch(key, op.branch, op.new_name, run)
        : run());
      this.notify(out ? `${label}: ${out}` : tr("{0}しました", label));
      ok = true;
    } catch (e) {
      this.notifyError(tr("{0}に失敗", label), e);
    } finally {
      repo.busy = "";
      repo.busyPath = null;
    }
    this.showResult(repo, path, label, ok);
    await this.refresh(repoId);
    return ok;
  }

  /**
   * 終わった操作の結果を、一覧のその worktree の行に {@link RESULT_MS} だけ出す（すぐ終わる操作は「…中」の印が一瞬で
   * 消えて、押したことが分からないため）
   */
  private showResult(repo: Repo, path: string, label: string, ok: boolean) {
    const id = newId();
    // worktree ごとに持つ（別の worktree の操作が続けて終わっても、先の結果を消さない）
    repo.results = [...repo.results.filter((r) => r.path !== path), { id, path, label, ok }];
    setTimeout(() => {
      repo.results = repo.results.filter((r) => r.id !== id);
    }, RESULT_MS);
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
        this.selectWorktree(repoId, known.worktree, true);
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

  /**
   * start（branch の完全な ref 名かコミット）から新しい branch を作り、worktree（path）をそこに切り替える。
   * 未コミットの変更は git がそのまま持っていく。作れたら、その worktree に移る（ほかの worktree や、作っている間に別の
   * リポジトリの区画に移っていても、作った branch が見えるように）
   */
  async createBranch(repoId: number, path: string, name: string, start: string): Promise<boolean> {
    const op = { op: "create_branch" as const, branch: name, start };
    const ok = await this.runOp(repoId, path, op, tr("「{0}」を作って切り替え", name));
    if (ok) this.selectWorktree(repoId, path, true);
    return ok;
  }

  /**
   * WSL に git がないとき、git を入れるコマンドを新しいターミナルで動かす（sudo のパスワードはそこで聞かれる）。
   * 入れば、定期的な状態の取り直しで git の機能を使えるようになる
   */
  installGit(repoId: number) {
    const repo = this.find(repoId);
    if (repo?.status?.kind !== "git_missing" || !repo.status.install) return;
    this.runInTerminal(repoId, repo.selected, repo.status.install, tr("git のインストール"));
  }

  /** フォルダとして開いているタブを含む git のリポジトリを、別のタブとして開く */
  async openEnclosingRepo(repoId: number) {
    const repo = this.find(repoId);
    if (!repo?.enclosingRepo) return;
    try {
      await this.open({ distro: repo.distro, path: repo.enclosingRepo });
    } catch (e) {
      this.notifyError(tr("リポジトリを開けません"), e);
    }
  }

  async openGitKraken(repoId: number, path: string) {
    const repo = this.find(repoId);
    if (!repo) return;
    try {
      await this.backend.openInGitKraken(repo.distro, path);
      this.notify(tr("GitKraken で開きます: {0}", path));
    } catch (e) {
      this.notifyError(tr("GitKraken を開けません"), e);
    }
  }
}
