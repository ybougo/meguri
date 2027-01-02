<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import { statusLabel, type AgentStatus } from "$lib/domain/agentStatus";

  interface Props {
    /** ターミナルの中のプログラムが知らせた状態（いちばん急ぎのもの） */
    status: AgentStatus | null;
    /** 見ていない間に出力があった */
    unread: boolean;
  }
  let { status, unread }: Props = $props();

  // 指示待ち（idle）は印を出さない。急ぎでない状態の代わりに「新しい出力」を出す
  const shown = $derived(status && status.state !== "idle" ? status : null);
</script>

{#if shown}
  <span class="mark {shown.state}" title={statusLabel(shown)} aria-label={statusLabel(shown)}>
    {#if shown.state === "blocked"}!{:else if shown.state === "error"}×{:else if shown.state === "done"}✓{/if}
  </span>
{:else if unread}
  <span class="mark unread" title={tr("新しい出力")} aria-label={tr("新しい出力")}></span>
{/if}

<style>
  .mark {
    flex: none;
    display: inline-grid;
    place-items: center;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    color: var(--on-status);
    font-size: 10px;
    font-weight: 700;
    line-height: 1;
  }
  .unread {
    width: 7px;
    height: 7px;
    margin: 0 3.5px;
    background: var(--accent);
  }
  .blocked {
    background: var(--warn);
  }
  .error {
    background: var(--danger);
  }
  .done {
    background: var(--ok);
  }
  /* 作業中は欠けた輪（動かさない） */
  .working {
    width: 11px;
    height: 11px;
    margin: 0 1.5px;
    border: 2px solid color-mix(in srgb, var(--accent) 30%, transparent);
    border-top-color: var(--accent);
    border-right-color: var(--accent);
  }
</style>
