<script lang="ts">
  import Spinner from "$lib/components/common/Spinner.svelte";
  import "$lib/components/sidebar/list.css";
  import { tr } from "$lib/i18n/i18n.svelte";
  import { onMount, untrack } from "svelte";
  import { onItemKey, type MenuItem } from "$lib/domain/menu";
  import { branchLabel, cleanupMarks, worktreeMenuItems, type BranchMenuContext } from "$lib/state/branchMenu";
  import type { AgentCli } from "$lib/domain/agent";
  import { confirmRequest } from "$lib/state/confirm.svelte";
  import { drag } from "$lib/state/drag.svelte";
  import { HoverHold } from "$lib/state/hoverHold.svelte";
  import { opMark, pullRequestOf, termsMark, type Repo, type Repos } from "$lib/state/repos.svelte";
  import StatusMark from "$lib/components/common/StatusMark.svelte";
  import CommitLine from "$lib/components/sidebar/CommitLine.svelte";
  import PaneDot from "$lib/components/sidebar/PaneDot.svelte";
  import PullRequestMark from "$lib/components/sidebar/PullRequestMark.svelte";
  import GitMark from "$lib/components/sidebar/GitMark.svelte";
  import NoteLine from "$lib/components/sidebar/NoteLine.svelte";
  import UpstreamCounts from "$lib/components/sidebar/UpstreamCounts.svelte";

  interface Props {
    repos: Repos;
    repo: Repo;
    /** 相対時刻の基準 */
    now: number;
    onmenu: (e: MouseEvent | KeyboardEvent, items: MenuItem[]) => void;
    /** 右クリックメニューを開いている（その間は並びを止める） */
    menuOpen: boolean;
    /** 片付けを頼む CLI（最後に選んだもの） */
    agentCli: AgentCli;
    onagentcli: (cli: AgentCli) => void;
    /** worktree で動いているターミナルの数（裏のワークスペースのものも含める） */
    countRunning: (repo: Repo, path: string) => number;
    /** URL を既定のブラウザで開く */
    onopenurl: (url: string) => void;
  }
  let { repos, repo, now, onmenu, menuOpen, agentCli, onagentcli, countRunning, onopenurl }: Props = $props();

  const items = $derived(repos.worktreeItems(repo));
  const pinned = $derived(repos.pinnedNames(repo, "worktree"));

  // 並びを止めるか（エージェントのコミットで、クリックしようとした行が動かないように）。決め方は HoverHold
  let list = $state<HTMLUListElement>();
  const hold = new HoverHold(() => menuOpen || confirmRequest() !== null);

  // 一覧が出たときにポインターがもう上にあれば止める（動かすまで pointer のイベントは起きない）
  onMount(() => hold.start(list?.matches(":hover") ?? false, document.hasFocus()));

  // 表示するリポジトリが変わったら前のリポジトリの並びを戻し、新しいリポジトリで決め直す。一覧が消えたときも戻す。
  // 止める処理は状態を読むので、取り直しのたびに動き直さないよう untrack する
  $effect(() => {
    const id = repo.id;
    const on = hold.held;
    untrack(() => repos.holdWorktreeOrder(id, on));
    return () => repos.holdWorktreeOrder(id, false);
  });

  function trackPointer(e: PointerEvent) {
    const el = list;
    hold.pointerMove(
      !!el && e.target instanceof Node && el.contains(e.target),
      () => !!el && document.elementsFromPoint(e.clientX, e.clientY).includes(el),
    );
  }

  function trackKey(e: KeyboardEvent) {
    // $effect は後で動くので、同じキーで worktree を移る処理より先にここで戻す
    if (hold.key(e.key)) repos.holdWorktreeOrder(repo.id, false);
  }

  const ctx: BranchMenuContext = $derived({
    repos,
    repo,
    now,
    agentCli,
    onagentcli,
    countRunning: (path: string) => countRunning(repo, path),
  });

  /** worktree で動いているターミナルの数と、いちばん急ぎの状態 */
  function terminalsOf(path: string) {
    const terms = repos.group(repo, path)?.terms ?? [];
    return { running: terms.filter((t) => !t.exited).length, ...termsMark(terms) };
  }
</script>

<!-- worktree モード（git でないフォルダはフォルダ 1 つ） -->
<!-- キーは、キーで worktree を移る処理より先に並びを戻すよう capture で受ける（移る順と画面の上下を合わせる） -->
<svelte:window
  onpointermove={trackPointer}
  onpointerout={(e) => {
    if (!e.relatedTarget) hold.pointerLeftWindow();
  }}
  onkeydowncapture={trackKey}
  onblur={() => hold.blur()}
  onfocus={() => hold.focus()}
/>

<ul class="wt-list" bind:this={list}>
  {#each items as it (it.path)}
    {@const terms = terminalsOf(it.path)}
    {@const op = opMark(repo, it.path)}
    {@const w = it.wt}
    {@const pr = pullRequestOf(repo, w?.branch)}
    {@const select = () => repos.selectWorktree(repo.id, it.path, true)}
    {@const menu = (e: MouseEvent | KeyboardEvent) => onmenu(e, worktreeMenuItems(ctx, it))}
    <li>
      <div
        class="item"
        class:selected={it.path === repo.selected}
        class:missing={it.missing || w?.prunable}
        role="button"
        tabindex="0"
        title={tr("{0}（ドラッグで区画に出す）", it.path)}
        onpointerdown={(e) => drag.start(e, { kind: "worktree", repoId: repo.id, path: it.path }, branchLabel(it))}
        onclick={select}
        oncontextmenu={menu}
        onkeydown={(e) => onItemKey(e, select, () => menu(e))}
      >
        <span class="row">
          <StatusMark status={terms.status} unread={terms.unread} />
          <span class="branch" class:detached={w?.detached}>{branchLabel(it)}</span>
          {#if op}<span class="tag busy" class:failed={op.failed}>
              {#if op.busy}<Spinner />{/if}
              {op.text}
            </span>{/if}
          {#if w?.is_main}<span class="tag">main</span>{/if}
          {#if w && !w.is_main && pinned.includes(it.path)}<span class="tag" title={tr("ピン留め")}>📌</span>{/if}
          {#if w?.locked}<span class="tag" title="locked">🔒</span>{/if}
          {#if w && !w.is_main}
            {@const marks = cleanupMarks(repo, w.branch)}
            <!-- PR が merged なら、同じ意味の印を 2 つ並べない -->
            {#if marks.merged && pr?.state !== "merged"}<GitMark
                kind="merged"
                title={tr("merged: 既定のブランチにマージ済み（右クリックで片付けを AI に頼めます）")}
              />{/if}
            {#if marks.gone}<GitMark
                kind="gone"
                title={tr("gone: 追跡していた remote のブランチが消えています（右クリックで片付けを AI に頼めます）")}
              />{/if}
          {/if}
          {#if pr}<PullRequestMark {pr} merged={cleanupMarks(repo, pr.branch).merged} onopen={onopenurl} />{/if}
        </span>
        <NoteLine text={repos.noteOf(repo, it.path)} />
        <!-- 2 行目の右端に、変更の数・上流との差・ターミナルの数を出す（1 行目に置くと、名前が長いときに数が増えると
             折り返して、行の高さが変わるため） -->
        <span class="line2">
          <span class="line2-main">
            {#if it.missing}
              <span class="sub">{tr("一覧から消えました（ターミナルは開いたまま）")}</span>
            {:else if w?.prunable}
              <span class="sub">{tr("作業ツリーが見つかりません")}</span>
            {:else if w?.commit}
              <CommitLine
                commit={w.commit}
                {now}
                detached={w.detached}
                oncopy={(text, what) => repos.copy(text, what)}
              />
            {:else if w}
              <span class="sub">{tr("コミットがありません")}</span>
            {:else}
              <span class="sub path">{it.path}</span>
            {/if}
          </span>
          <span class="meta">
            {#if w && w.dirty > 0}<span class="dirty" title={tr("未コミットの変更（untracked を含む）")}>
                {tr("変更")}
                {w.dirty}
              </span>{/if}
            <UpstreamCounts up={w?.upstream ?? null} />
            {#if terms.running > 0}<span class="terms" title={tr("ターミナル {0} 個", terms.running)}>
                &gt;_ {terms.running}
              </span>{/if}
            {#if it.path !== repo.selected && repos.isShown(repo.id, it.path)}<PaneDot />{/if}
          </span>
        </span>
      </div>
    </li>
  {/each}
</ul>

<style>
  .line2 {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .line2-main {
    flex: 1;
    min-width: 0;
  }
  .line2 .meta {
    flex: none;
    flex-wrap: nowrap;
  }
  .item.missing .branch {
    text-decoration: line-through;
    opacity: 0.6;
  }
  .branch.detached {
    color: var(--muted);
    font-weight: normal;
  }
  .terms {
    flex: none;
    padding: 0 5px;
    border-radius: 9px;
    background: var(--sidebar-hover);
    color: var(--muted);
    font-family: var(--mono);
    font-size: 11px;
  }
  .sub.path {
    display: block;
    font-family: var(--mono);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
