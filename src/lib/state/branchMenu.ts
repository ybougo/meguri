import { tr } from "$lib/i18n/i18n.svelte";
import type { MenuItem } from "$lib/domain/menu";
import { relativeTime } from "$lib/domain/time";
import type { Branch, Commit, RemoteBranch, Stash, Upstream, Worktree } from "$lib/ipc/git";
import { closeTerminals } from "$lib/state/closing";
import { askChoice, askConfirm, askText } from "$lib/state/confirm.svelte";
import { AGENT_CLIS, type AgentCli } from "$lib/domain/agent";
import { newBranchError, shortRef, trimInput } from "$lib/domain/worktree";
import { askPullRequest } from "$lib/state/agentRequests";
import {
  baseName,
  type CleanupTarget,
  type PinKind,
  type Repo,
  type Repos,
  type WorktreeItem,
} from "$lib/state/repos.svelte";

/** 左の一覧（branch・worktree）の右クリックメニューと、そこから動かす git の操作に使う Repos のところ */
export type BranchMenuHost = Pick<
  Repos,
  | "copy"
  | "runOp"
  | "stashPop"
  | "hasGitKraken"
  | "openGitKraken"
  | "reveal"
  | "group"
  | "closeTerminal"
  | "hideTerminal"
  | "closingStops"
  | "noteOf"
  | "noteRepo"
  | "setNote"
  | "pinnedNames"
  | "togglePin"
  | "askToCleanUp"
  | "distroName"
  | "switchBranch"
  | "trackBranch"
  | "askToCreatePullRequest"
  | "notify"
>;

/** メニューを作るときの前提。now は相対時刻の基準 */
export interface BranchMenuContext {
  repos: BranchMenuHost;
  repo: Repo;
  now: number;
  /**
   * その branch で worktree を作るダイアログを開く（なければメニューに出さない）。remote は remote の欄から開いたときの
   * remote 名つきの名前（`fork/topic`。同じ名前の branch がほかの remote にあっても、選んだものを追跡するように）
   */
  oncreateworktree?: (repo: Repo, branch: string, remote: string | null) => void;
  /**
   * start（branch の完全な ref 名）から branch を作るダイアログを開く（なければメニューに出さない）。repo はメニューを
   * 作ったときのリポジトリ（メニューを開いたまま別のリポジトリに移っても、そのリポジトリの ref で作らないように）
   */
  oncreatebranch?: (repo: Repo, start: string) => void;
  /** 片付けを頼むときに最初に選んでおく CLI（最後に選んだもの）。なければ片付けの項目を出さない */
  agentCli?: AgentCli;
  /** 片付けを頼むときに選んだ CLI を覚える（次からの既定にする） */
  onagentcli?: (cli: AgentCli) => void;
  /** worktree で動いているターミナルの数（裏のワークスペースのものも含める）。なければこのワークスペースの分だけ数える */
  countRunning?: (path: string) => number;
}

/** worktree のブランチで作った stash（新しい順。detached HEAD なら detached で作ったもの） */
export function stashesOf(repo: Repo, w: Worktree): Stash[] {
  const s = repo.status;
  return s?.kind === "repo" ? s.stashes.filter((st) => st.branch === w.branch) : [];
}

/** worktree の項目の名前。ブランチ名、なければ（detached や git でないフォルダ）フォルダ名。同じコミットの worktree も見分けられる */
export function branchLabel(it: WorktreeItem): string {
  return it.wt?.branch ?? baseName(it.path);
}

/** 追跡先の表示。同じ名前なら remote 名だけ（origin/feat/x → origin）、違えば全部 */
export function upstreamLabel(branch: string, upstream: string): string {
  return upstream.endsWith(`/${branch}`) ? upstream.slice(0, -(branch.length + 1)) : upstream;
}

/** stash（untracked も含める）。確認もメッセージの入力もせずにすぐ動かす（pop で元に戻せる） */
export function stash(ctx: BranchMenuContext, path: string): Promise<boolean> {
  return ctx.repos.runOp(ctx.repo.id, path, { op: "stash" }, "stash");
}

/**
 * 上流に合わせる。確認したときのブランチ・HEAD・上流のコミットを渡し、確認している間にエージェントがブランチを
 * 切り替えたりコミットしたりしていれば、バックエンドが reset せずに止める（確認していないものを消さないように）
 */
export async function resetToUpstream(ctx: BranchMenuContext, path: string, label: string, w: Worktree, up: Upstream) {
  const { branch, head, dirty } = w;
  const upstream = up.hash;
  if (!branch || !head || !upstream) return;
  const lost = [
    dirty > 0 ? tr("未コミットの変更（{0} 件。untracked のファイルは残ります）", dirty) : "",
    up.ahead > 0 ? tr("push していないコミット {0} 個", up.ahead) : "",
  ].filter(Boolean);
  const message =
    tr("「{0}」を {1} に合わせます（git reset --hard）。よろしいですか？", label, up.name) +
    (lost.length > 0 ? tr("\n\n次のものが消えます:") : "");
  if (!(await askConfirm(message, { ok: "reset", danger: true, points: lost }))) return;
  void ctx.repos.runOp(ctx.repo.id, path, { op: "reset_to_upstream", branch, head, upstream }, "reset");
}

/** 切り替えの確認に添える、未コミットの変更の数（なければ空） */
function dirtyNote(current: Worktree | null): string {
  const dirty = current?.dirty ?? 0;
  return dirty > 0
    ? tr("\n\n未コミットの変更が {0} 件あります（切り替え先に持ち越されるか、切り替えに失敗することがあります）", dirty)
    : "";
}

/**
 * 切り替えを確かめる。確かめている間に選んでいる worktree が変わったら（状態を取り直して別の worktree に移ったなど）、
 * 確かめたのと別の場所で切り替えないよう止める
 */
async function confirmSwitch(ctx: BranchMenuContext, message: string): Promise<boolean> {
  const path = ctx.repo.selected;
  if (!(await askConfirm(message, { ok: tr("切り替える") }))) return false;
  if (ctx.repo.selected === path) return true;
  ctx.repos.notify(tr("確かめている間に選んでいる worktree が変わったので、切り替えませんでした"), true);
  return false;
}

/**
 * branch モードで項目を押したとき。worktree で使っている branch はその worktree に移る（git は動かさないので確認なし）。
 * 使っていない branch は確認してから切り替える（未コミットの変更は持ち越されるか、切り替えに失敗することがあるので数も出す）
 */
export async function openBranch(ctx: BranchMenuContext, b: Branch, current: Worktree | null) {
  if (b.name === current?.branch) return;
  if (b.worktree) return void ctx.repos.switchBranch(ctx.repo.id, b.name);
  const message = tr("「{0}」に切り替えますか？（git switch）", b.name) + dirtyNote(current);
  if (!(await confirmSwitch(ctx, message))) return;
  void ctx.repos.switchBranch(ctx.repo.id, b.name);
}

/** remote only の欄で項目を押したとき。確認してから、追跡する branch を作って切り替える */
export async function openRemote(ctx: BranchMenuContext, rb: RemoteBranch, current: Worktree | null) {
  const message =
    tr("{0} を追跡する branch を作って切り替えますか？（git switch --track）", rb.name) + dirtyNote(current);
  if (!(await confirmSwitch(ctx, message))) return;
  void ctx.repos.trackBranch(ctx.repo.id, rb.name);
}

function copyItems(repos: BranchMenuHost, name: string | null, c: Commit | null): MenuItem[] {
  const items: MenuItem[] = [];
  const nameLabel = tr("ブランチ名");
  if (name) items.push({ label: tr("{0}をコピー", nameLabel), hint: name, action: () => repos.copy(name, nameLabel) });
  if (c) {
    items.push({ label: tr("ハッシュをコピー"), hint: c.hash, action: () => repos.copy(c.hash, tr("ハッシュ")) });
    items.push({
      label: tr("コミット名をコピー"),
      hint: c.subject,
      action: () => repos.copy(c.subject, tr("コミット名")),
    });
  }
  return items;
}

/** pull・reset。上流がないときは出さない */
function syncItems(ctx: BranchMenuContext, path: string, label: string, w: Worktree): MenuItem[] {
  const up = w.upstream;
  const items = [
    ...(up ? pullItems(ctx, path, label, w, up) : []),
    ...pushItems(ctx, path, label, w),
    ...upstreamIntegrateItems(ctx, path, w),
    ...integrateItems(ctx, path, w),
    ...pullRequestItems(ctx, path, w),
  ];
  return items.length > 0 ? [...items, "separator"] : [];
}

/** 既定のブランチ（完全な ref 名）の、remote を除いた名前（PR の向け先。例: refs/remotes/origin/main → main） */
function baseNameOf(def: string): string {
  return def.replace(/^refs\/remotes\/[^/]+\/|^refs\/heads\//, "");
}

/**
 * 既定のブランチ（完全な ref 名）。worktree の branch が既定のブランチそのもの（同じ名前の branch か、それを上流に
 * している branch）なら null（取り込むものも、PR の向け先もないため。上流のない手元の main で PR を頼むと、AI が
 * 既定のブランチに直接 push することがある）
 */
function defaultFor(ctx: BranchMenuContext, w: Worktree): string | null {
  const def = ctx.repo.status?.kind === "repo" ? ctx.repo.status.default_branch : null;
  if (!def || !w.branch) return null;
  if (w.branch === baseNameOf(def) || (w.upstream && def === `refs/remotes/${w.upstream.name}`)) return null;
  return def;
}

/**
 * 既定のブランチを rebase・merge で取り込む。先にその remote を fetch する。未コミットの変更があれば押せない（git が
 * 止めるか、conflict したときに変更と混ざるため）。conflict したら、変更の一覧から AI に解決を頼める
 */
function integrateItems(ctx: BranchMenuContext, path: string, w: Worktree): MenuItem[] {
  const onto = defaultFor(ctx, w);
  return onto ? integrateWith(ctx, path, w, onto, tr("{0} を取り込む…", shortRef(onto))) : [];
}

type IntegrateHow = "merge" | "rebase";
/** 前に選んだ取り込み方（次に取り込むときに最初に選んでおく） */
let lastHow: IntegrateHow = "merge";

/**
 * onto（branch の完全な ref 名）を worktree の今の branch に取り込む項目（既定のブランチ・上流・branch モードの右クリックで
 * 共通）。merge か rebase かは押した後に選ぶ（右クリックに 2 つ並べると見分けにくいため）。detached と、onto が今の
 * branch 自身のときは出さない
 */
function integrateWith(ctx: BranchMenuContext, path: string, w: Worktree, onto: string, label: string): MenuItem[] {
  const branch = w.branch;
  if (!branch || onto === `refs/heads/${branch}`) return [];
  return [
    {
      label,
      hint: w.dirty > 0 ? tr("未コミットの変更があります") : "merge / rebase",
      disabled: !!ctx.repo.busy || w.dirty > 0,
      action: () => void integrate(ctx, path, w, branch, onto),
    },
  ];
}

/**
 * 取り込み方（merge・rebase）を選んでもらってから取り込む。push 済みの branch を rebase すると送るのに force push が
 * 要ることも書く（上流そのものへの rebase は、手元のコミットを積み直すだけで普通の push で送れるので書かない）
 */
export async function integrate(ctx: BranchMenuContext, path: string, w: Worktree, branch: string, onto: string) {
  const name = shortRef(onto);
  const rewrites = w.upstream !== null && onto !== `refs/remotes/${w.upstream.name}`;
  const message =
    tr("{0} を {1} に取り込みます。", name, branch) +
    tr(
      "\n\nmerge: 履歴をそのまま残して取り込みます（merge コミットを作るかは git の設定に従います）。\nrebase: {0} のコミットを {1} の上に積み直します。",
      branch,
      name,
    ) +
    (rewrites ? tr("push 済みなので、rebase した後に送るには force push が要ります。") : "");
  const how = await askChoice(
    message,
    { label: tr("取り込み方"), options: ["merge", "rebase"] as const, initial: lastHow },
    {
      ok: tr("取り込む"),
    },
  );
  if (!how) return;
  lastHow = how;
  void ctx.repos.runOp(
    ctx.repo.id,
    path,
    { op: "integrate", branch, onto, how },
    tr("{0} の取り込み（{1}）", name, how),
  );
}

/**
 * 手元の branch に対応する remote の branch（上流と、同じ名前のもの。完全な ref 名）。remote の欄は手元にある branch を
 * 出さないので、手元の branch の右クリックから remote の最新も取り込めるように。実在する remote の branch だけ（上流が
 * 手元の branch のときなどは出さない）
 */
function remoteOf(ctx: BranchMenuContext, b: Branch): string[] {
  const s = ctx.repo.status;
  if (s?.kind !== "repo") return [];
  return s.remote_branches
    .filter((rb) => rb.name === b.upstream?.name || rb.branch === b.name)
    .map((rb) => `refs/remotes/${rb.name}`);
}

/**
 * 今いる branch の上流（remote の branch）を取り込む。上流が進んでいるときだけ（pull が早送りできずに失敗したときに、
 * 画面から続けられるように）。上流が既定のブランチでも出す（既定のブランチの取り込みは、それを上流にしている branch
 * には出さないので重ならない）
 */
function upstreamIntegrateItems(ctx: BranchMenuContext, path: string, w: Worktree): MenuItem[] {
  const up = w.upstream;
  const s = ctx.repo.status;
  if (!up || up.behind === 0 || s?.kind !== "repo" || !s.remote_branches.some((rb) => rb.name === up.name)) return [];
  return integrateWith(ctx, path, w, `refs/remotes/${up.name}`, tr("{0} を取り込む…", up.name));
}

/**
 * branch モードの右クリックで、その branch（onto。完全な ref 名）を、選んでいる worktree の今の branch に取り込む項目。
 * 既定のブランチ以外の branch からも取り込めるように
 */
function integrateFromItems(ctx: BranchMenuContext, ...ontos: string[]): MenuItem[] {
  const s = ctx.repo.status;
  const w = s?.kind === "repo" ? s.worktrees.find((x) => x.path === ctx.repo.selected && !x.bare && !x.prunable) : null;
  const branch = w?.branch;
  if (!w || !branch) return [];
  const items = ontos.flatMap((onto) =>
    integrateWith(ctx, w.path, w, onto, tr("{0} を {1} に取り込む…", shortRef(onto), branch)),
  );
  return items.length > 0 ? [...items, "separator"] : [];
}

/** PR の作成を AI に頼む（既定のブランチ以外の branch で、CLI を選べるときだけ） */
function pullRequestItems(ctx: BranchMenuContext, path: string, w: Worktree): MenuItem[] {
  const { agentCli, onagentcli } = ctx;
  const onto = defaultFor(ctx, w);
  if (!onto || !agentCli || !onagentcli) return [];
  const base = baseNameOf(onto);
  const confirmed = { branch: w.branch, head: w.head };
  const prefs = { agentCli, setAgentCli: onagentcli };
  return [
    {
      label: tr("PR を作る…"),
      hint: tr("AI に頼む"),
      action: () => void askPullRequest(ctx.repos, prefs, ctx.repo.id, path, confirmed, base),
    },
  ];
}

/** branch の名前を変える（`git branch -m`）。worktree で使っている branch も変えられる（git が worktree の HEAD も直す） */
export async function renameBranch(ctx: BranchMenuContext, b: Branch) {
  // stash は作ったときの branch の名前で見分けるので、名前を変えると一覧から pop できなくなることを知らせる
  const s = ctx.repo.status;
  const stashes = s?.kind === "repo" ? s.stashes.filter((st) => st.branch === b.name).length : 0;
  const message =
    tr("branch「{0}」の新しい名前", b.name) +
    (stashes > 0
      ? tr(
          "\n\nこの branch で作った stash が {0} 件あります。名前を変えると、一覧からは pop できなくなります（git stash list には残ります）",
          stashes,
        )
      : "");
  const answer = await askText(message, b.name, { ok: tr("名前を変える") });
  if (answer === null) return;
  const name = trimInput(answer);
  if (name === b.name) return;
  const problem = newBranchError(ctx.repo.status, name);
  if (problem) {
    ctx.repos.notify(problem, true);
    return;
  }
  void ctx.repos.runOp(
    ctx.repo.id,
    ctx.repo.selected,
    { op: "rename_branch", branch: b.name, new_name: name },
    tr("branch「{0}」の名前の変更", b.name),
  );
}

/** pull・reset（上流があるときだけ） */
function pullItems(ctx: BranchMenuContext, path: string, label: string, w: Worktree, up: Upstream): MenuItem[] {
  const busy = !!ctx.repo.busy;
  return [
    {
      label: up.behind > 0 ? tr("pull（{0} 個取り込む）", up.behind) : "pull",
      hint: "git pull --ff-only",
      disabled: busy,
      action: () => void ctx.repos.runOp(ctx.repo.id, path, { op: "pull" }, "pull"),
    },
    {
      label: tr("reset（{0} に合わせる）", up.name),
      hint: "git reset --hard",
      danger: true,
      // ブランチ・HEAD・上流のコミットが分からないと、確認したものに合わせられないので出さない
      disabled: busy || !w.branch || !w.head || !up.hash,
      action: () => void resetToUpstream(ctx, path, label, w, up),
    },
  ];
}

/**
 * push と force push（branch にいるときだけ）。上流がなければ remote に同じ名前で作って上流にする。force push は、上流の
 * ほうが進んでいる（rebase などで分かれた）ときだけ出す（そうでなければ push で足りる）
 */
function pushItems(ctx: BranchMenuContext, path: string, label: string, w: Worktree): MenuItem[] {
  const branch = w.branch;
  if (!branch) return [];
  const busy = !!ctx.repo.busy;
  const up = w.upstream;
  const push: MenuItem = {
    label: !up ? tr("push（remote に作る）") : up.ahead > 0 ? tr("push（{0} 個送る）", up.ahead) : "push",
    hint: up ? "git push" : "git push -u",
    disabled: busy || (up !== null && up.ahead === 0),
    action: () => void ctx.repos.runOp(ctx.repo.id, path, { op: "push", branch }, "push"),
  };
  if (!up || up.behind === 0) return [push];
  return [
    push,
    {
      label: "force push…",
      hint: "git push --force-with-lease",
      danger: true,
      // 確認したときの branch と上流のコミットが分からないと、確認したものを送れないので押せない
      disabled: busy || !w.head || !up.hash,
      action: () => void forcePush(ctx, path, label, w, up),
    },
  ];
}

/**
 * force push を確かめてから送る。確認したときの branch と上流のコミットを渡し、どちらかが変わっていれば送らない
 * （確認していないコミットを送ったり、確認した後にほかの人が push したものを消したりしないように）
 */
export async function forcePush(ctx: BranchMenuContext, path: string, label: string, w: Worktree, up: Upstream) {
  const { branch, head } = w;
  const upstream = up.hash;
  if (!branch || !head || !upstream) return;
  const message = tr(
    "「{0}」を {1} に上書きで送ります（git push --force-with-lease）。よろしいですか？",
    label,
    up.name,
  );
  const points = [tr("{0} にしかないコミット {1} 個が remote から消えます", up.name, up.behind)];
  if (!(await askConfirm(message, { ok: "force push", danger: true, points }))) return;
  void ctx.repos.runOp(
    ctx.repo.id,
    path,
    { op: "force_push", branch, head, upstream, upstream_name: up.name },
    "force push",
  );
}

/** stash・stash pop（pop はそのブランチのいちばん新しい stash） */
function stashItems(ctx: BranchMenuContext, path: string, w: Worktree): MenuItem[] {
  const latest = stashesOf(ctx.repo, w)[0];
  const busy = !!ctx.repo.busy;
  return [
    {
      label: w.dirty > 0 ? tr("stash（変更 {0} 件）", w.dirty) : "stash",
      hint: "git stash -u",
      disabled: busy || w.dirty === 0,
      action: () => void stash(ctx, path),
    },
    {
      label: latest ? tr("stash pop（{0}の stash）", relativeTime(latest.time, ctx.now)) : "stash pop",
      hint: "git stash pop",
      disabled: busy || !latest,
      action: () => latest && void ctx.repos.stashPop(ctx.repo.id, path, latest),
    },
    "separator",
  ];
}

/**
 * 既定のブランチに入っていない（消すと、ほかの branch に入っていないコミットをたどれなくなる）かもしれない。merged の印は
 * 既定のブランチと同じコミットを指すものには付かないので、それは入っているものとする
 */
function maybeUnmerged(repo: Repo, x: { merged: boolean; commit: Commit | null }): boolean {
  const s = repo.status;
  if (x.merged || s?.kind !== "repo") return !x.merged;
  const def = s.default_branch;
  const tip =
    s.remote_branches.find((rb) => `refs/remotes/${rb.name}` === def)?.commit?.hash ??
    s.branches.find((b) => `refs/heads/${b.name}` === def)?.commit?.hash;
  return !tip || tip !== x.commit?.hash;
}

const UNMERGED = () =>
  tr("既定のブランチに merge していないかもしれません。ほかの branch に入っていないコミットは、たどれなくなります");

/**
 * 手元の branch を消す。remote を渡せば、手元を消せることを確かめてから remote の branch も消す（remote で失敗したら手元は
 * 残す）。どちらも確認したときのコミットを渡し、確認した後に進んでいれば消さない
 */
export async function deleteBranch(ctx: BranchMenuContext, b: Branch, remote: RemoteBranch | null) {
  const commit = b.commit?.hash;
  const remoteCommit = remote?.commit?.hash;
  if (!commit || (remote && !remoteCommit)) return;
  const unmerged = maybeUnmerged(ctx.repo, b) || (remote !== null && maybeUnmerged(ctx.repo, remote));
  const points = [
    unmerged ? UNMERGED() : "",
    b.upstream && b.upstream.ahead > 0 ? tr("push していないコミットが {0} 個あります", b.upstream.ahead) : "",
    remote ? tr("remote の {0} も消します（ほかの人の作業にも影響します）", remote.name) : "",
  ].filter(Boolean);
  const message = remote
    ? tr("branch「{0}」と {1} を削除しますか？", b.name, remote.name)
    : tr("branch「{0}」を削除しますか？", b.name);
  if (!(await askConfirm(message, { ok: tr("削除"), danger: true, points }))) return;
  const target = remote && remoteCommit ? { remote: remote.remote, branch: remote.branch, commit: remoteCommit } : null;
  void ctx.repos.runOp(
    ctx.repo.id,
    ctx.repo.selected,
    { op: "delete_branch", branch: b.name, commit, remote: target },
    tr("branch「{0}」を削除", b.name),
  );
}

/** remote の branch を消す（`git push <remote> --delete`）。確認したときのコミットのままのときだけ消す */
export async function deleteRemoteBranch(ctx: BranchMenuContext, rb: RemoteBranch) {
  const commit = rb.commit?.hash;
  if (!commit) return;
  const message = tr("remote の branch「{0}」を削除しますか？", rb.name);
  const points = [
    maybeUnmerged(ctx.repo, rb) ? UNMERGED() : "",
    tr("remote から消すので、ほかの人の作業にも影響します"),
  ].filter(Boolean);
  if (!(await askConfirm(message, { ok: tr("削除"), danger: true, points }))) return;
  void ctx.repos.runOp(
    ctx.repo.id,
    ctx.repo.selected,
    { op: "delete_remote_branch", remote: rb.remote, branch: rb.branch, commit },
    tr("branch「{0}」を削除", rb.name),
  );
}

/**
 * 手元の branch を消す項目。worktree で使っている branch は git が消さないので出さない。上流が remote の branch なら、
 * それも一緒に消す項目も出す
 */
function deleteItems(ctx: BranchMenuContext, b: Branch): MenuItem[] {
  if (b.worktree || !b.commit) return [];
  const s = ctx.repo.status;
  const up =
    b.upstream && !b.upstream_gone && s?.kind === "repo"
      ? s.remote_branches.find((rb) => rb.name === b.upstream?.name && rb.commit)
      : undefined;
  const disabled = !!ctx.repo.busy;
  return [
    "separator",
    { label: tr("branch を削除…"), danger: true, disabled, action: () => void deleteBranch(ctx, b, null) },
    ...(up
      ? [
          {
            label: tr("branch と {0} を削除…", up.name),
            danger: true,
            disabled,
            action: () => void deleteBranch(ctx, b, up),
          },
        ]
      : []),
  ];
}

/** remote の branch を消す項目 */
function deleteRemoteItems(ctx: BranchMenuContext, rb: RemoteBranch): MenuItem[] {
  if (!rb.commit) return [];
  const disabled = !!ctx.repo.busy;
  return [
    "separator",
    {
      label: tr("remote の branch を削除…"),
      hint: `git push ${rb.remote} --delete`,
      danger: true,
      disabled,
      action: () => void deleteRemoteBranch(ctx, rb),
    },
  ];
}

/**
 * 作る項目: start（branch の完全な ref 名）から新しい branch を作って選んでいる worktree を切り替えるものと、その branch で
 * worktree を作るもの（作成と環境構築は AI に頼む）。worktree の項目は branch が null なら出さない
 */
function createItems(
  ctx: BranchMenuContext,
  start: string,
  branch: string | null,
  remote: string | null = null,
): MenuItem[] {
  const items: MenuItem[] = [];
  const { oncreatebranch, oncreateworktree, repo } = ctx;
  if (oncreatebranch) items.push({ label: tr("ここから branch を作る…"), action: () => oncreatebranch(repo, start) });
  if (oncreateworktree && branch !== null) {
    items.push({
      label: tr("この branch で worktree を作る…"),
      hint: tr("AI に頼む"),
      action: () => oncreateworktree(repo, branch, remote),
    });
  }
  return items.length ? [...items, "separator"] : [];
}

/** worktree で頼んでいることのメモを書く（git のリポジトリのときだけ。空にすると消す） */
export async function editNote(ctx: BranchMenuContext, path: string, label: string) {
  // 書き始めたときのリポジトリ（書いている間に WSL の既定が変わったら、別のディストリビューションのメモに書かない）
  const expected = ctx.repos.noteRepo(ctx.repo);
  const text = await askText(
    tr("「{0}」で頼んでいることのメモ（1 行。空にすると消す）", label),
    ctx.repos.noteOf(ctx.repo, path),
    { ok: tr("保存") },
  );
  if (text !== null) ctx.repos.setNote(ctx.repo.id, path, text, expected);
}

function noteItem(ctx: BranchMenuContext, path: string, label: string): MenuItem[] {
  if (ctx.repo.status?.kind !== "repo") return [];
  const note = ctx.repos.noteOf(ctx.repo, path);
  return [
    { label: note ? tr("メモを書き直す…") : tr("メモを書く…"), action: () => void editNote(ctx, path, label) },
    "separator",
  ];
}

/** 一覧の上のほうにピン留めする・外す（保存先のリポジトリが分からなければ出さない） */
function pinItem(ctx: BranchMenuContext, kind: PinKind, name: string): MenuItem[] {
  if (!ctx.repos.noteRepo(ctx.repo)) return [];
  const pinned = ctx.repos.pinnedNames(ctx.repo, kind).includes(name);
  return [
    {
      label: pinned ? tr("ピン留めを外す") : tr("ピン留めする"),
      action: () => ctx.repos.togglePin(ctx.repo.id, kind, name),
    },
    "separator",
  ];
}

/** branch が既定のブランチにマージ済みか・上流が消えたか（片付けてよい印） */
export function cleanupMarks(repo: Repo, branch: string | null): { merged: boolean; gone: boolean } {
  const b = branch && repo.status?.kind === "repo" ? repo.status.branches.find((x) => x.name === branch) : undefined;
  return { merged: !!b?.merged, gone: !!b?.remote_gone };
}

/**
 * worktree の片付け（worktree と branch の削除、DB などの後片付け）を AI に頼む。頼む CLI を選んで確かめてから頼む。
 * その worktree で動いているターミナルがあれば、その数も出す（頼むのはメインの worktree の新しいターミナル。動いている
 * ターミナルは閉じない）
 */
export async function askCleanUp(ctx: BranchMenuContext, w: Worktree) {
  const initial = ctx.agentCli;
  if (!initial || ctx.repo.status?.kind !== "repo") return;
  // 確かめる前の worktree とリポジトリ（頼む前に、今の状態と照らし合わせる）
  const target: CleanupTarget = {
    path: w.path,
    branch: w.branch,
    head: w.head,
    detached: w.detached,
    distro: ctx.repos.distroName(ctx.repo.id),
    commonDir: ctx.repo.status.common_dir,
  };
  const running =
    ctx.countRunning?.(w.path) ?? ctx.repos.group(ctx.repo, w.path)?.terms.filter((t) => !t.exited).length ?? 0;
  const name = w.branch ?? w.path;
  const message =
    running > 0
      ? tr(
          "「{0}」で動いているターミナルが {1} 個あります。閉じずに、片付け（worktree と branch の削除など）を AI に頼みますか？\n（片付けが終わると、そのターミナルの作業場所はなくなります）",
          name,
          running,
        )
      : tr("「{0}」の片付け（worktree と branch の削除など）を AI に頼みますか？", name);
  const cli = await askChoice(message, { label: tr("頼む AI"), options: AGENT_CLIS, initial }, { ok: tr("頼む") });
  if (!cli) return;
  ctx.onagentcli?.(cli);
  void ctx.repos.askToCleanUp(ctx.repo.id, target, cli);
}

/**
 * 片付けを AI に頼む項目（メインの worktree と、フォルダのないもの、locked のものには出さない。locked は消さないよう
 * 守っている印で、外付けのドライブが外れてフォルダがなくても prunable にならないため）
 */
function cleanupItem(ctx: BranchMenuContext, w: Worktree): MenuItem[] {
  // linked worktree から開いた bare のリポジトリでは、開いたパスがメインの代わりになる（そこで CLI を動かすので出さない）
  if (!ctx.agentCli || w.is_main || w.bare || w.locked || w.path === ctx.repo.path) return [];
  const { merged, gone } = cleanupMarks(ctx.repo, w.branch);
  const why = merged ? tr("マージ済み") : gone ? tr("上流が消えた") : "";
  return [
    "separator",
    {
      label: tr("片付けを AI に頼む…"),
      hint: why || undefined,
      danger: true,
      action: () => void askCleanUp(ctx, w),
    },
  ];
}

function gitKrakenItem(ctx: BranchMenuContext, path: string): MenuItem[] {
  if (!ctx.repos.hasGitKraken) return [];
  return [
    "separator",
    { label: tr("GitKraken で開く"), hint: baseName(path), action: () => ctx.repos.openGitKraken(ctx.repo.id, path) },
  ];
}

/** worktree のパスから、その worktree の片付けの項目 */
function cleanupOf(ctx: BranchMenuContext, path: string | null): MenuItem[] {
  const w = path && ctx.repo.status?.kind === "repo" ? ctx.repo.status.worktrees.find((x) => x.path === path) : null;
  return w && !w.prunable ? cleanupItem(ctx, w) : [];
}

/** branch モードの手元のブランチ。今いるブランチ（current の worktree のもの）なら pull・reset・stash も出す */
export function branchMenuItems(ctx: BranchMenuContext, b: Branch, current: Worktree | null): MenuItem[] {
  const isCurrent = current != null && b.name === current.branch;
  return [
    ...(isCurrent ? syncItems(ctx, current.path, b.name, current) : []),
    ...(isCurrent ? stashItems(ctx, current.path, current) : []),
    ...(isCurrent ? [] : integrateFromItems(ctx, `refs/heads/${b.name}`, ...remoteOf(ctx, b))),
    ...pinItem(ctx, "branch", b.name),
    ...(b.worktree ? noteItem(ctx, b.worktree, b.name) : []),
    ...cleanupOf(ctx, b.worktree),
    // ほかの worktree で使っている branch では worktree を作れない（git が止める）
    ...createItems(ctx, `refs/heads/${b.name}`, b.worktree ? null : b.name),
    { label: tr("名前を変える…"), disabled: !!ctx.repo.busy, action: () => void renameBranch(ctx, b) },
    ...copyItems(ctx.repos, b.name, b.commit),
    ...gitKrakenItem(ctx, ctx.repo.selected),
    ...deleteItems(ctx, b),
  ];
}

/** branch モードの remote のブランチ */
export function remoteMenuItems(ctx: BranchMenuContext, rb: RemoteBranch): MenuItem[] {
  return [
    ...integrateFromItems(ctx, `refs/remotes/${rb.name}`),
    ...createItems(ctx, `refs/remotes/${rb.name}`, rb.branch, rb.name),
    ...copyItems(ctx.repos, rb.branch, rb.commit),
    {
      label: tr("remote 名つきでコピー"),
      hint: rb.name,
      action: () => ctx.repos.copy(rb.name, tr("ブランチ名")),
    },
    ...gitKrakenItem(ctx, ctx.repo.selected),
    ...deleteRemoteItems(ctx, rb),
  ];
}

/**
 * 消えた worktree に残ったターミナルをまとめて閉じる。一覧から消えたものは、閉じると一覧からも外れる。フォルダだけ
 * 消えて prunable になったものは git の一覧に残るので、ターミナルだけを閉じる。ターミナルがなければ出さない
 */
function goneTerminalsItem(ctx: BranchMenuContext, it: WorktreeItem): MenuItem[] {
  const terms = ctx.repos.group(ctx.repo, it.path)?.terms ?? [];
  if (terms.length === 0) return [];
  return [
    {
      label: it.missing ? tr("ターミナルを閉じて一覧から外す") : tr("ターミナルを閉じる"),
      hint: String(terms.length),
      action: () => void closeTerminals(ctx.repos, [...terms]),
    },
  ];
}

/**
 * worktree モードの項目。消えた worktree（一覧から消えたもの・フォルダだけ消えて prunable になったもの）には、
 * コピーと、残ったターミナルを閉じる項目だけを出す（フォルダがないので、git の操作やエクスプローラーは使えない）。
 * git のないフォルダ（wt がない）はエクスプローラーで開ける
 */
export function worktreeMenuItems(ctx: BranchMenuContext, it: WorktreeItem): MenuItem[] {
  const w = it.wt;
  const gone = it.missing || !!w?.prunable;
  const live = w && !gone ? w : null;
  return [
    ...(live ? syncItems(ctx, it.path, branchLabel(it), live) : []),
    ...(live ? stashItems(ctx, it.path, live) : []),
    // メインの worktree はいつも先頭なので、ピン留めは出さない
    ...(w && !it.missing && !w.is_main ? pinItem(ctx, "worktree", it.path) : []),
    // メモは設定だけで書けるので、フォルダが消えて prunable になったものでも、git の一覧にあれば書き直せる
    ...(w && !it.missing ? noteItem(ctx, it.path, branchLabel(it)) : []),
    ...copyItems(ctx.repos, w?.branch ?? null, w?.commit ?? null),
    { label: tr("パスをコピー"), hint: it.path, action: () => ctx.repos.copy(it.path, tr("パス")) },
    ...(gone
      ? goneTerminalsItem(ctx, it)
      : [{ label: tr("エクスプローラーで開く"), action: () => ctx.repos.reveal(ctx.repo.id, it.path, false) }]),
    ...(live ? gitKrakenItem(ctx, it.path) : []),
    ...(live ? cleanupItem(ctx, live) : []),
  ];
}
