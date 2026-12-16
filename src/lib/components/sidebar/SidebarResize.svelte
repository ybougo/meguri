<script lang="ts">
  import { onDestroy } from "svelte";
  import { tr } from "$lib/i18n/i18n.svelte";

  interface Props {
    width: number;
    min: number;
    max: number;
    onresize: (width: number) => void;
    onresized: () => void;
  }
  let { width, min, max, onresize, onresized }: Props = $props();
  let drag = $state<{ id: number; x: number; width: number } | null>(null);

  function resize(next: number) {
    onresize(Math.round(Math.min(max, Math.max(min, next))));
  }

  function start(e: PointerEvent) {
    if (e.button !== 0 || drag) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX, width };
    document.body.classList.add("resizing-col");
  }

  function move(e: PointerEvent) {
    if (drag?.id === e.pointerId) resize(drag.width + e.clientX - drag.x);
  }

  function end(e: PointerEvent) {
    if (drag?.id !== e.pointerId) return;
    drag = null;
    document.body.classList.remove("resizing-col");
    onresized();
  }

  function key(e: KeyboardEvent) {
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const step = 12;
    switch (e.key) {
      case "ArrowLeft":
        resize(width - step);
        break;
      case "ArrowRight":
        resize(width + step);
        break;
      case "Home":
        resize(min);
        break;
      case "End":
        resize(max);
        break;
      default:
        return;
    }
    e.preventDefault();
    onresized();
  }

  onDestroy(() => {
    if (!drag) return;
    document.body.classList.remove("resizing-col");
    onresized();
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (幅を調整できる境目はキーボードでも操作する) -->
<div
  class="sash"
  class:dragging={drag !== null}
  role="separator"
  tabindex="0"
  aria-label={tr("左の一覧の幅")}
  aria-controls="worktree-sidebar"
  aria-orientation="vertical"
  aria-valuemin={min}
  aria-valuemax={max}
  aria-valuenow={width}
  onpointerdown={start}
  onpointermove={move}
  onpointerup={end}
  onpointercancel={end}
  onlostpointercapture={end}
  onkeydown={key}
></div>

<style>
  .sash {
    cursor: col-resize;
    touch-action: none;
    background: var(--bg);
  }
  .sash:hover,
  .sash.dragging,
  .sash:focus-visible {
    outline: none;
    background: var(--accent);
  }
</style>
