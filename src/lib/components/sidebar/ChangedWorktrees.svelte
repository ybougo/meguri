<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import type { ChangedWorktree } from "$lib/state/repos.svelte";

  interface Props {
    /** 選んでいる worktree と、変更のあるほかの worktree */
    items: ChangedWorktree[];
    /** 下の一覧に変更を出している worktree のパス */
    shown: string;
    onshow: (path: string) => void;
  }
  let { items, shown, onshow }: Props = $props();
</script>

<!-- 「変更」の一覧の上に出す、変更のある worktree。押すと、区画の worktree は切り替えずに下の一覧だけを替える -->
<div class="worktrees" role="tablist" aria-label={tr("変更を見る worktree")}>
  {#each items as it (it.path)}
    <button
      role="tab"
      aria-selected={it.path === shown}
      class:on={it.path === shown}
      title={it.selected
        ? tr("{0}（選んでいる worktree）", it.path)
        : tr("{0}（クリックで、この worktree の変更を下に出す。ターミナルは切り替えない）", it.path)}
      onclick={() => onshow(it.path)}
    >
      <span class="name">{it.name}</span>
      {#if it.selected}<span class="tag">{tr("選択中")}</span>{/if}
      <span class="count" class:none={it.dirty === 0}>{it.dirty}</span>
    </button>
  {/each}
</div>

<style>
  /* worktree が多くても、下の一覧が見えるように高さを抑える */
  .worktrees {
    display: flex;
    flex: none;
    flex-direction: column;
    max-height: 132px;
    margin: 2px 8px 6px;
    padding-bottom: 4px;
    border-bottom: 1px solid var(--border);
    overflow-y: auto;
  }
  button {
    display: flex;
    flex: none;
    align-items: center;
    gap: 6px;
    min-width: 0;
    padding: 1px 6px;
    border: none;
    border-radius: 5px;
    background: transparent;
    color: var(--muted);
    font-size: 12px;
    line-height: 20px;
    text-align: left;
  }
  button:hover {
    background: var(--sidebar-hover);
  }
  button.on {
    background: var(--panel);
    color: var(--text);
    font-weight: 600;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tag {
    flex: none;
    color: var(--muted);
    font-size: 11px;
    font-weight: 400;
  }
  .count {
    flex: none;
    margin-left: auto;
    color: var(--accent);
    font-weight: 700;
  }
  .count.none {
    color: var(--muted);
    font-weight: 400;
  }
</style>
