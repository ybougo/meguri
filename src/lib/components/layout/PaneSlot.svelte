<script lang="ts">
  import type { Snippet } from "svelte";
  import type { Rect } from "$lib/state/drag.svelte";

  interface Props {
    /** 重ねる区画の本体の位置（右側の左上から）。なければ隠す（中身は作り直さずに残す） */
    rect: Rect | undefined;
    /**
     * 中を押した・中にフォーカスが移った（区画をフォーカスする）。押した時点でも知らせるのは、差分の行番号や
     * 消した行、見出しの文字などフォーカスを受け取らない所を押しても区画を切り替えるため
     */
    onactivate: () => void;
    children: Snippet;
  }
  let { rect, onactivate, children }: Props = $props();
</script>

<div
  class="slot"
  class:hidden={!rect}
  style:left="{rect?.x ?? 0}px"
  style:top="{rect?.y ?? 0}px"
  style:width="{rect?.w ?? 0}px"
  style:height="{rect?.h ?? 0}px"
  onfocusin={onactivate}
  onpointerdowncapture={onactivate}
>
  {@render children()}
</div>

<style>
  /* 区画のカードの下の角（区画の縁の内側）に合わせて丸く切る */
  .slot {
    position: absolute;
    overflow: hidden;
    border-radius: 0 0 calc(var(--radius) - 1px) calc(var(--radius) - 1px);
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
