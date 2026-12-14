<script lang="ts">
  import type { Snippet } from "svelte";
  import type { Rect } from "./drag.svelte";

  interface Props {
    /** 重ねる区画の本体の位置（右側の左上から）。なければ隠す（中身は作り直さずに残す） */
    rect: Rect | undefined;
    onfocusin: () => void;
    children: Snippet;
  }
  let { rect, onfocusin, children }: Props = $props();
</script>

<div
  class="slot"
  class:hidden={!rect}
  style:left="{rect?.x ?? 0}px"
  style:top="{rect?.y ?? 0}px"
  style:width="{rect?.w ?? 0}px"
  style:height="{rect?.h ?? 0}px"
  {onfocusin}
>
  {@render children()}
</div>

<style>
  .slot {
    position: absolute;
    pointer-events: auto;
  }
  .hidden {
    display: none;
  }
  /* ドラッグ中・大きさの変更中は、ターミナル（中の CLI）にマウスの操作を渡さない */
  :global(body.dragging) .slot,
  :global(body.resizing-col) .slot,
  :global(body.resizing-row) .slot {
    pointer-events: none;
  }
</style>
