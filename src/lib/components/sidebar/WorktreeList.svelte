<script lang="ts">
  import "$lib/components/sidebar/list.css";
  import { tr } from "$lib/i18n/i18n.svelte";
  import { onItemKey, type MenuItem } from "$lib/domain/menu";
  import { branchLabel, worktreeMenuItems, type BranchMenuContext } from "$lib/state/branchMenu";
  import { drag } from "$lib/state/drag.svelte";
  import { termsMark, worktreeItems, type Repo, type Repos } from "$lib/state/repos.svelte";
  import StatusMark from "$lib/components/common/StatusMark.svelte";
  import CommitLine from "$lib/components/sidebar/CommitLine.svelte";
  import PaneDot from "$lib/components/sidebar/PaneDot.svelte";
  import UpstreamCounts from "$lib/components/sidebar/UpstreamCounts.svelte";

  interface Props {
    repos: Repos;
    repo: Repo;
    /** 相対時刻の基準 */
    now: number;
    onmenu: (e: MouseEvent | KeyboardEvent, items: MenuItem[]) => void;
  }
  let { repos, repo, now, onmenu }: Props = $props();

  const items = $derived(worktreeItems(repo));
  const ctx: BranchMenuContext = $derived({ repos, repo, now });

  /** worktree で動いているターミナルの数と、いちばん急ぎの状態 */
  function terminalsOf(path: string) {
    const terms = repos.group(repo, path)?.terms ?? [];
    return { running: terms.filter((t) => !t.exited).length, ...termsMark(terms) };
  }
</script>

<!-- worktree モード（git でないフォルダはフォルダ 1 つ） -->
<ul class="wt-list">
  {#each items as it (it.path)}
    {@const terms = terminalsOf(it.path)}
    {@const w = it.wt}
    {@const select = () => repos.selectWorktree(repo.id, it.path)}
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
          {#if w?.is_main}<span class="tag">main</span>{/if}
          {#if w?.locked}<span class="tag" title="locked">🔒</span>{/if}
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
        {#if it.missing}
          <span class="sub">{tr("一覧から消えました（ターミナルは開いたまま）")}</span>
        {:else if w?.prunable}
          <span class="sub">{tr("作業ツリーが見つかりません")}</span>
        {:else if w?.commit}
          <CommitLine commit={w.commit} {now} oncopy={(text, what) => repos.copy(text, what)} />
        {:else if w}
          <span class="sub">{tr("コミットがありません")}</span>
        {:else}
          <span class="sub path">{it.path}</span>
        {/if}
      </div>
    </li>
  {/each}
</ul>

<style>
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
