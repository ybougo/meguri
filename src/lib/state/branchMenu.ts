import { tr } from "$lib/i18n/i18n.svelte";
import type { MenuItem } from "$lib/domain/menu";
import { relativeTime } from "$lib/domain/time";
import type { Branch, Commit, RemoteBranch, Stash, Upstream, Worktree } from "$lib/ipc/git";
import { closeTerminals } from "$lib/state/closing";
import { askChoice, askConfirm, askText } from "$lib/state/confirm.svelte";
import { AGENT_CLIS, type AgentCli } from "$lib/domain/agent";
import { baseName, type CleanupTarget, type Repo, type Repos, type WorktreeItem } from "$lib/state/repos.svelte";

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
  | "noteOf"
  | "noteRepo"
  | "setNote"
  | "askToCleanUp"
  | "distroName"
  | "switchBranch"
  | "trackBranch"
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
  oncreateworktree?: (branch: string, remote: string | null) => void;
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

/** worktree の項目の名前。ブランチ名、detached なら短いハッシュ、git でなければフォルダ名 */
export function branchLabel(it: WorktreeItem): string {
  const w = it.wt;
  if (!w) return baseName(it.path);
  if (w.branch) return w.branch;
  return `(detached) ${w.head?.slice(0, 7) ?? ""}`;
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
    dirty > 0 ? tr("・未コミットの変更（{0} 件。untracked のファイルは残ります）", dirty) : "",
    up.ahead > 0 ? tr("・push していないコミット {0} 個", up.ahead) : "",
  ].filter(Boolean);
  const detail = lost.length > 0 ? tr("\n\n次のものが消えます:\n{0}", lost.join("\n")) : "";
  const message = tr("「{0}」を {1} に合わせます（git reset --hard）。{2}\n\nよろしいですか？", label, up.name, detail);
  if (!(await askConfirm(message, { ok: "reset", danger: true }))) return;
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
  if (!up) return [];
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
    "separator",
  ];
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

/** その branch で worktree を作る（作成と環境構築は AI に頼む） */
function createWorktreeItem(ctx: BranchMenuContext, branch: string, remote: string | null = null): MenuItem[] {
  const open = ctx.oncreateworktree;
  if (!open) return [];
  return [
    { label: tr("この branch で worktree を作る…"), hint: tr("AI に頼む"), action: () => open(branch, remote) },
    "separator",
  ];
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
    ...(b.worktree ? noteItem(ctx, b.worktree, b.name) : []),
    ...cleanupOf(ctx, b.worktree),
    // ほかの worktree で使っている branch では作れない（git が止める）
    ...(b.worktree ? [] : createWorktreeItem(ctx, b.name)),
    ...copyItems(ctx.repos, b.name, b.commit),
    ...gitKrakenItem(ctx, ctx.repo.selected),
  ];
}

/** branch モードの remote のブランチ */
export function remoteMenuItems(ctx: BranchMenuContext, rb: RemoteBranch): MenuItem[] {
  return [
    ...createWorktreeItem(ctx, rb.branch, rb.name),
    ...copyItems(ctx.repos, rb.branch, rb.commit),
    {
      label: tr("remote 名つきでコピー"),
      hint: rb.name,
      action: () => ctx.repos.copy(rb.name, tr("ブランチ名")),
    },
    ...gitKrakenItem(ctx, ctx.repo.selected),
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
