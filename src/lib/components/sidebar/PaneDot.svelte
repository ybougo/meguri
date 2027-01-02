<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
</script>

<!-- ほかの区画に出している印 -->
<span class="pane-dot" title={tr("ほかの区画に出しています")}></span>

<style>
  /* 中を塗らない水色の〇。状態の印と紛れないよう行の右端に置く */
  .pane-dot {
    flex: none;
    width: 8px;
    height: 8px;
    border: 1.5px solid var(--accent);
    border-radius: 50%;
  }
</style>
