<script lang="ts">
  import type { Snippet } from "svelte";
  import Self from "$lib/components/layout/LayoutView.svelte";
  import type { LayoutNode, SplitNode } from "$lib/domain/layout";

  interface Props {
    node: LayoutNode;
    /** 区画 1 つを描く */
    pane: Snippet<[number]>;
    /** 境目をドラッグして大きさを変え終えた */
    onresized: () => void;
  }
  let { node, pane, onresized }: Props = $props();

  /** 区画の最小の大きさ（px） */
  const MIN = 160;
  let el = $state<HTMLDivElement>();

  /** 子の key。区画は ID、分割は最初の区画の ID から作る（描き直しても中のターミナルは止まらない） */
  function key(n: LayoutNode): string {
    let first: LayoutNode = n;
    while (first.kind === "split") first = first.children[0];
    return `${n.kind}-${first.id}`;
  }

  /** i 番目の子とその前の子の境目をドラッグする */
  function startResize(e: PointerEvent, split: SplitNode, i: number) {
    if (e.button !== 0 || !el) return;
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const row = split.dir === "row";
    const total = row ? el.clientWidth : el.clientHeight;
    const start = row ? e.clientX : e.clientY;
    const a = split.sizes[i - 1];
    const b = split.sizes[i];
    const min = Math.min(MIN / total, (a + b) / 2);
    document.body.classList.add(row ? "resizing-col" : "resizing-row");

    const move = (ev: PointerEvent) => {
      const delta = ((row ? ev.clientX : ev.clientY) - start) / total;
      const next = Math.min(Math.max(a + delta, min), a + b - min);
      split.sizes[i - 1] = next;
      split.sizes[i] = a + b - next;
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      document.body.classList.remove("resizing-col", "resizing-row");
      onresized();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  }
</script>

{#if node.kind === "pane"}
  <!-- 区画が変わったら作り直す（要素を別の区画に使い回さない） -->
  {#key node.id}
    {@render pane(node.id)}
  {/key}
{:else}
  {@const split = node}
  <div class="split {split.dir}" bind:this={el}>
    {#each split.children as child, i (key(child))}
      {#if i > 0}
        <div
          class="sash"
          role="separator"
          aria-orientation={split.dir === "row" ? "vertical" : "horizontal"}
          onpointerdown={(e) => startResize(e, split, i)}
        ></div>
      {/if}
      <div class="cell" style:flex="{split.sizes[i]} 1 0px">
        <Self node={child} {pane} {onresized} />
      </div>
    {/each}
  </div>
{/if}

<style>
  .split {
    display: flex;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
  }
  .split.column {
    flex-direction: column;
  }
  .cell {
    display: flex;
    min-width: 0;
    min-height: 0;
  }
  /* 区画の間のすき間。つかめる所だと分かるよう、乗せたときだけ真ん中に水色の線を出す */
  .sash {
    flex: none;
    background: transparent;
    transition: background-color 0.12s ease;
  }
  .row > .sash {
    width: 6px;
    cursor: col-resize;
  }
  .column > .sash {
    height: 6px;
    cursor: row-resize;
  }
  .row > .sash:hover,
  .row > .sash:active {
    background: linear-gradient(90deg, transparent 2px, var(--accent) 2px, var(--accent) 4px, transparent 4px);
  }
  .column > .sash:hover,
  .column > .sash:active {
    background: linear-gradient(180deg, transparent 2px, var(--accent) 2px, var(--accent) 4px, transparent 4px);
  }
</style>
