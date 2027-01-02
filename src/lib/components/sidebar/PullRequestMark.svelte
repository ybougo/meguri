<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import type { PullRequest } from "$lib/ipc/git";

  interface Props {
    pr: PullRequest;
    /** branch が既定のブランチにマージ済み（PR が merged の行には git の印を出さないので、ツールチップで伝える） */
    merged: boolean;
    /** 既定のブラウザで開く */
    onopen: (url: string) => void;
  }
  let { pr, merged, onopen }: Props = $props();
  const about = $derived(
    tr("PR #{0}（{1}）: {2}\n{3}\nクリックでブラウザで開く", pr.number, pr.state, pr.title, pr.url),
  );
  const title = $derived(merged ? `${about}\n${tr("merged: 既定のブランチにマージ済み")}` : about);
</script>

<!-- 一覧の行に出す、branch に対応する GitHub の PR。git の状態のアイコン（GitMark）と違い、番号を添えて枠で囲む -->
<button
  class="pr {pr.state}"
  {title}
  aria-label={title}
  onpointerdown={(e) => e.stopPropagation()}
  onkeydown={(e) => e.stopPropagation()}
  onclick={(e) => {
    e.stopPropagation();
    onopen(pr.url);
  }}
>
  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
    <circle cx="4" cy="3.5" r="1.8" />
    <circle cx="4" cy="12.5" r="1.8" />
    <path d="M4 5.3v5.4" />
    {#if pr.state === "merged"}
      <circle cx="12" cy="9" r="1.8" />
      <path d="M4.1 5.4C4.5 7.8 7 9 10.2 9" />
    {:else}
      <circle cx="12" cy="12.5" r="1.8" />
      {#if pr.state === "closed"}
        <path d="M12 10.7V8.2M10.2 2l3.6 3.6m0-3.6-3.6 3.6" />
      {:else if pr.state === "draft"}
        <path d="M12 10.7v-1.2M12 6.9V5.7M12 3.3v-.2" />
      {:else}
        <path d="M12 10.7V5.5a2 2 0 0 0-2-2H7.8M9.6 1.6 7.7 3.5l1.9 1.9" />
      {/if}
    {/if}
  </svg>
  #{pr.number}
</button>

<style>
  .pr {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 3px;
    padding: 0 5px;
    border: 1px solid color-mix(in srgb, currentColor 40%, transparent);
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
    font-family: var(--mono);
    font-size: 11px;
  }
  .pr:hover {
    background: color-mix(in srgb, currentColor 15%, transparent);
  }
  .pr.open {
    color: var(--ok);
  }
  .pr.merged {
    color: var(--merged);
  }
  .pr.closed {
    color: var(--danger);
  }
  svg {
    fill: none;
    stroke: currentColor;
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-width: 1.4;
  }
</style>
