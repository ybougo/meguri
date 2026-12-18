<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";

  interface Props {
    /** worktree で頼んでいることのメモ（空なら何も出さない） */
    text: string;
  }
  let { text }: Props = $props();
</script>

{#if text}
  <span class="note" title={tr("メモ: {0}（右クリックで書き直す）", text)}>✎ {text}</span>
{/if}

<style>
  .note {
    display: block;
    min-width: 0;
    overflow: hidden;
    color: var(--accent);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
