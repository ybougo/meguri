<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import { onMount, tick } from "svelte";
  import PickerDialog from "$lib/components/common/PickerDialog.svelte";
  import StatusMark from "$lib/components/common/StatusMark.svelte";
  import { statusLabel } from "$lib/domain/agentStatus";
  import { keepSelection, outputAge, rankTerminals } from "$lib/domain/terminalList";
  import type { WorkspaceTerminal, Workspaces } from "$lib/state/workspaces.svelte";

  interface Props {
    workspaces: Workspaces;
    /** 閉じる（選んだときは、そのターミナルに移った後） */
    onclose: () => void;
  }
  let { workspaces, onclose }: Props = $props();

  /** 最後に出力があってからの時間の基準（開いている間は 1 秒ごとに進める） */
  let now = $state(Date.now());

  let query = $state("");
  /**
   * 選んでいるターミナルの ID。行の番号で覚えると、出力や状態が変わって並びが入れ替わったときに、Enter で別の
   * ターミナルに移ってしまうため。開いたとき・語を変えたとき・選んでいたものがなくなったとき（候補がなかったところに
   * 出てきたときも）は、その時点の先頭を選んで ID を持ち続ける
   */
  let chosen = $state<number | null>(null);
  /** chosen を選んだときの語（語が変わったら先頭を選び直す） */
  let chosenFor: string | null = null;
  let list = $state<HTMLUListElement>();

  const entries = $derived(
    workspaces.terminals.map((t) => ({
      target: t,
      label: workspaces.terminalLabel(t),
      text: `${workspaces.terminalLabel(t)} ${workspaces.displayName(t.workspace)}`,
      status: t.term.status,
      lastOutput: t.term.lastOutput,
      exited: t.term.exited,
    })),
  );
  const results = $derived(rankTerminals(entries, query));
  const index = $derived(results.findIndex((r) => r.target.term.id === chosen));

  $effect(() => {
    const ids = results.map((r) => r.target.term.id);
    const next = keepSelection(ids, query === chosenFor ? chosen : null);
    chosenFor = query;
    if (next !== chosen) chosen = next;
  });

  function pick(target?: WorkspaceTerminal) {
    const picked = target ?? results[index]?.target;
    if (!picked) return;
    workspaces.jumpToTerminal(picked);
    onclose();
  }

  async function onKey(e: KeyboardEvent) {
    // 日本語入力の変換中のキー（確定の Enter・候補の ↑↓）は入力欄に任せる
    if (e.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      pick();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = results.length;
      if (n === 0) return;
      const from = Math.max(0, index);
      chosen = results[(from + (e.key === "ArrowDown" ? 1 : -1) + n) % n].target.term.id;
      await tick();
      list?.querySelector(".sel")?.scrollIntoView({ block: "nearest" });
    }
  }

  onMount(() => {
    const timer = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(timer);
  });
</script>

<PickerDialog label={tr("ターミナルを指定して移る")} oncancel={onclose}>
  <input
    bind:value={query}
    onkeydown={onKey}
    placeholder={tr("リポジトリ・ブランチ・タブの名前で絞り込み")}
    spellcheck="false"
    autocomplete="off"
  />
  <ul bind:this={list}>
    {#if results.length === 0}
      <li class="none">
        {entries.length === 0 ? tr("開いているターミナルはありません") : tr("一致するターミナルはありません")}
      </li>
    {/if}
    {#each results as r, i (r.target.term.id)}
      <li>
        <button
          class:sel={i === index}
          class:exited={r.exited}
          onclick={() => pick(r.target)}
          tabindex="-1"
          onpointermove={() => (chosen = r.target.term.id)}
        >
          <span class="mark"><StatusMark status={r.status} unread={r.target.term.unread} /></span>
          <span class="name">{r.label}</span>
          <span class="state">
            {r.exited ? tr("終了") : r.status && r.status.state !== "idle" ? statusLabel(r.status) : ""}
          </span>
          <span class="age" title={tr("最後に出力があってからの時間")}>{outputAge(r.lastOutput, now)}</span>
        </button>
      </li>
    {/each}
  </ul>
  <p class="foot">
    {tr("{0} 個", entries.length)}
    {tr("・ ↑↓ で選び Enter で移る ・ Esc で閉じる")}
  </p>
</PickerDialog>

<style>
  /* 行の文字の色は PickerDialog が決めるので、中の名前に付ける */
  .exited .name {
    color: var(--muted);
  }
  .mark {
    display: inline-grid;
    flex: none;
    place-items: center;
    width: 14px;
  }
  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    font-size: 13px;
    text-overflow: ellipsis;
  }
  .state,
  .age {
    flex: none;
    color: var(--muted);
    font-size: 12px;
  }
  .age {
    min-width: 5em;
    text-align: right;
  }
</style>
