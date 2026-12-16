<script lang="ts">
  import { onMount, tick } from "svelte";
  import type { MenuItem } from "$lib/domain/menu";

  interface Props {
    x: number;
    y: number;
    anchor?: HTMLElement;
    above?: boolean;
    items: MenuItem[];
    onclose: () => void;
  }
  let { x, y, anchor, above = false, items, onclose }: Props = $props();

  let el: HTMLDivElement;
  let left = $state(0);
  let top = $state(0);

  onMount(() => {
    left = x;
    top = y;
    // 画面からはみ出さないように寄せる
    const place = () => {
      if (!el?.isConnected) return;
      const r = el.getBoundingClientRect();
      left = Math.max(4, Math.min(x, window.innerWidth - r.width - 4));
      top = Math.max(4, Math.min(above ? y - r.height : y, window.innerHeight - r.height - 4));
    };
    const observer = new ResizeObserver(place);
    observer.observe(el);
    void tick().then(() => {
      if (!el?.isConnected) return;
      place();
      el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    });
    const outside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!el.contains(target) && !anchor?.contains(target)) onclose();
    };
    const wheel = (e: WheelEvent) => {
      if (!el.contains(e.target as Node)) onclose();
    };
    const close = () => onclose();
    window.addEventListener("mousedown", outside, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("wheel", wheel, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("mousedown", outside, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("wheel", wheel);
    };
  });

  function onKeydown(e: KeyboardEvent) {
    const buttons = [...el.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape") {
      e.preventDefault();
      onclose();
      anchor?.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const d = e.key === "ArrowDown" ? 1 : -1;
      buttons[(i + d + buttons.length) % buttons.length]?.focus();
    } else if (e.key === "Tab") {
      e.preventDefault();
    }
  }

  function run(action: () => void) {
    onclose();
    action();
  }
</script>

<div
  class="menu"
  role="menu"
  tabindex="-1"
  bind:this={el}
  style:left="{left}px"
  style:top="{top}px"
  onkeydown={onKeydown}
>
  {#each items as item, i (i)}
    {#if item === "separator"}
      <div class="sep" role="separator"></div>
    {:else}
      <button
        role="menuitem"
        class:danger={item.danger}
        disabled={item.disabled}
        title={item.hint ? `${item.label}（${item.hint}）` : item.label}
        onclick={() => run(item.action)}
      >
        <span class="label">{item.label}</span>
        {#if item.hint}<span class="hint">{item.hint}</span>{/if}
      </button>
    {/if}
  {/each}
</div>

<style>
  .menu {
    position: fixed;
    z-index: 100;
    min-width: 200px;
    max-width: 360px;
    max-height: calc(100vh - 8px);
    overflow-y: auto;
    padding: 4px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--panel);
    box-shadow: 0 10px 28px var(--shadow);
    font-size: 13px;
  }
  .menu:focus {
    outline: none;
  }
  button {
    display: flex;
    align-items: center;
    gap: 16px;
    width: 100%;
    padding: 4px 10px;
    border: none;
    border-radius: 6px;
    background: transparent;
    text-align: left;
  }
  button:hover:not(:disabled),
  button:focus-visible {
    outline: none;
    background: var(--sidebar-hover);
  }
  button.danger {
    color: var(--danger);
  }
  button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .label {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hint {
    flex: none;
    max-width: 50%;
    overflow: hidden;
    color: var(--muted);
    font-family: var(--mono);
    font-size: 11px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sep {
    height: 1px;
    margin: 4px 6px;
    background: var(--border);
  }
</style>
