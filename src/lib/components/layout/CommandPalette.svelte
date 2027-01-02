<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import { tick } from "svelte";
  import PickerDialog from "$lib/components/common/PickerDialog.svelte";
  import { filterCommands, type PaletteCommand } from "$lib/domain/commands";

  interface Props {
    /** 一覧を作る（開いている間、使っている状態が変わるたびに作り直す） */
    commands: () => PaletteCommand[];
    /** 閉じる（選んだときは、動かす前に閉じる） */
    onclose: () => void;
  }
  let { commands, onclose }: Props = $props();

  let query = $state("");
  // 開いている間も状態に合わせて作り直す（エージェントが branch を切り替えた・変更を足したなどを、出している項目と
  // 確認の文に反映する。開いたときのまま動かすと、確かめていない状態で操作してしまうため）
  const all = $derived(commands());
  const results = $derived(filterCommands(all, query));
  /**
   * 選んでいる行の id。語を変えたら、押せる最初の行を選び直す。語はそのままで選んでいた行が消えた・押せなくなった
   * （状態が変わって作り直した）ときは選ばない（ほかの行に移ると、Enter で選んだつもりのない操作を動かすため）
   */
  let chosen = $state<string | null>(null);
  /** chosen を選んだときの語 */
  let chosenFor: string | null = null;
  let list = $state<HTMLUListElement>();

  $effect(() => {
    const ok = results.some((c) => c.id === chosen && !c.disabled);
    if (query !== chosenFor) {
      chosenFor = query;
      if (!ok) chosen = results.find((c) => !c.disabled)?.id ?? null;
    } else if (!ok && chosen !== null) {
      chosen = null;
    }
  });

  /** 選んだコマンド（今出している項目）を動かす。確認やダイアログを出すものがあるので、一覧を閉じてから動かす */
  function run(id: string | null) {
    const picked = all.find((c) => c.id === id);
    if (!picked || picked.disabled) return;
    onclose();
    picked.run();
  }

  async function onKey(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      run(chosen);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      // 押せない行は飛ばす
      const enabled = results.filter((c) => !c.disabled);
      const n = enabled.length;
      if (n === 0) return;
      const at = enabled.findIndex((c) => c.id === chosen);
      const step = e.key === "ArrowDown" ? 1 : -1;
      chosen = enabled[at < 0 ? 0 : (at + step + n) % n].id;
      await tick();
      list?.querySelector(".sel")?.scrollIntoView({ block: "nearest" });
    }
  }
</script>

<PickerDialog label={tr("コマンドの一覧")} oncancel={onclose}>
  <input
    bind:value={query}
    onkeydown={onKey}
    placeholder={tr("操作の名前で探す（例: pull、メモ、最大化）")}
    spellcheck="false"
    autocomplete="off"
  />
  <ul bind:this={list}>
    {#if results.length === 0}
      <li class="none">{tr("一致する操作はありません")}</li>
    {/if}
    {#each results as c (c.id)}
      <li>
        <button
          class:sel={c.id === chosen}
          class:danger={c.danger}
          disabled={c.disabled}
          tabindex="-1"
          onclick={() => run(c.id)}
          onpointermove={() => !c.disabled && (chosen = c.id)}
        >
          <span class="group">{c.group}</span>
          <span class="label">{c.label}</span>
          {#if c.hint}<span class="hint" title={c.hint}>{c.hint}</span>{/if}
          {#if c.keys}<kbd>{c.keys}</kbd>{/if}
        </button>
      </li>
    {/each}
  </ul>
  <p class="foot">
    <span><kbd>↑↓</kbd> {tr("選ぶ")}</span>
    <span><kbd>Enter</kbd> {tr("動かす")}</span>
    <span><kbd>Esc</kbd> {tr("閉じる")}</span>
  </p>
</PickerDialog>

<style>
  .group {
    flex: none;
    max-width: 40%;
    overflow: hidden;
    color: var(--muted);
    font-size: 12px;
    text-overflow: ellipsis;
  }
  .label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    font-size: 13px;
    text-overflow: ellipsis;
  }
  .danger .label {
    color: var(--danger);
  }
  button:disabled .label {
    color: var(--muted);
  }
  .hint {
    flex: none;
    max-width: 30%;
    overflow: hidden;
    color: var(--muted);
    font-size: 12px;
    text-overflow: ellipsis;
  }
  kbd {
    flex: none;
    color: var(--muted);
    font: inherit;
    font-size: 11px;
  }
</style>
