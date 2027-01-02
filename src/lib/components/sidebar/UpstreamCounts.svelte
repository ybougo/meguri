<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import type { Upstream } from "$lib/ipc/git";

  /** 上流との差（遅れ ↓・先行 ↑ の順）。上流がなければ何も出さない */
  let { up }: { up: Upstream | null } = $props();
</script>

{#if up}
  {#if up.behind > 0}<span class="behind" title={tr("{0} に新しいコミットが {1} 個", up.name, up.behind)}>
      ↓{up.behind}
    </span>{/if}
  {#if up.ahead > 0}<span class="ahead" title={tr("{0} より {1} 先行", up.name, up.ahead)}>↑{up.ahead}</span>{/if}
{/if}

<style>
  .ahead,
  .behind {
    flex: none;
    font-family: var(--mono);
    font-size: 12px;
  }
  .ahead {
    color: var(--muted);
  }
  .behind {
    color: var(--accent);
    font-weight: 600;
  }
</style>
