<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import { onMount, tick } from "svelte";
  import PickerDialog from "$lib/components/common/PickerDialog.svelte";
  import StatusMark from "$lib/components/common/StatusMark.svelte";
  import { statusLabel } from "$lib/domain/agentStatus";
  import { groupTerminals, keepSelection, outputAge, rankTerminals } from "$lib/domain/terminalList";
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
  /** プロジェクト（ワークスペースのリポジトリ）ごとのまとまり。まとまりは、いちばん急ぎのターミナルがあるものから */
  const groups = $derived(
    groupTerminals(
      rankTerminals(entries, query),
      (r) => `${r.target.workspace.id}:${r.target.repo.id}`,
      (r) => workspaces.terminalProject(r.target),
    ),
  );
  /** 画面に出す順（↑↓ で移る順） */
  const results = $derived(groups.flatMap((g) => g.entries));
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
    {#each groups as g (g.key)}
      <li class="group" title={g.title}>{g.title}</li>
      {#each g.entries as r (r.target.term.id)}
        <li>
          <button
            class:sel={r.target.term.id === chosen}
            class:exited={r.exited}
            onclick={() => pick(r.target)}
            tabindex="-1"
            onpointermove={() => (chosen = r.target.term.id)}
          >
            <span class="mark"><StatusMark status={r.status} unread={r.target.term.unread} /></span>
            <span class="name" title={r.label}>{workspaces.terminalPlace(r.target)}</span>
            <span class="state">
              {r.exited ? tr("終了") : r.status && r.status.state !== "idle" ? statusLabel(r.status) : ""}
            </span>
            <span class="age" title={tr("最後に出力があってからの時間")}>{outputAge(r.lastOutput, now)}</span>
          </button>
        </li>
      {/each}
    {/each}
  </ul>
  <p class="foot">
    <span>{tr("{0} 個", entries.length)}</span>
    <span><kbd>↑↓</kbd> {tr("選ぶ")}</span>
    <span><kbd>Enter</kbd> {tr("移る")}</span>
    <span><kbd>Esc</kbd> {tr("閉じる")}</span>
  </p>
</PickerDialog>

<style>
  /*
   * プロジェクトの見出し（押せない）。↑↓ で下へ移っても、選んだ行がどのプロジェクトのものか分かるよう、一覧の上端に
   * 貼り付ける
   */
  .group {
    position: sticky;
    top: 0;
    z-index: 1;
    background: var(--panel);
    padding: 8px 10px 2px;
    overflow: hidden;
    color: var(--muted);
    font-size: 11px;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* ↑↓ でスクロールしたときに、貼り付けた見出しの下に選んだ行が隠れないように */
  li button {
    scroll-margin-top: 28px;
  }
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
