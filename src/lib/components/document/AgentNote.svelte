<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import { onMount } from "svelte";
  import { rangeLabel } from "$lib/domain/chief";
  import { CHIEF_DEST, lineLabel, type AgentTargets, type LineRef, type QueueDest } from "$lib/domain/agent";

  interface Props {
    /** 選んだ行 */
    target: LineRef;
    /** 送り先の候補（ターミナルが増えたり閉じたりすると変わる） */
    targets: AgentTargets;
    /** チーフに聞くときに、質問に添える箇所の文 */
    chiefExcerpt: () => string;
    /** コメントを添えて送る。dest は送り先の value */
    onsend: (comment: string, dest: string) => void;
    /**
     * 送らずにためておく（後で、ためたものをまとめて 1 つの依頼として送る）。ためたものは変更の一覧から送るので、
     * git のリポジトリでなければ渡さない（ためるボタンを出さない）。dest は一緒に覚える送り先（なければ null）
     */
    onqueue?: (comment: string, dest: QueueDest | null) => void;
    oncancel: () => void;
  }
  let { target, targets, chiefExcerpt, onsend, onqueue, oncancel }: Props = $props();

  let comment = $state("");
  /** 自分で選んだ送り先。選んでいない・その送り先がなくなったら、候補の最初に選ぶものに従う */
  let chosen = $state<string | null>(null);
  /** 選んだ送り先（ターミナル）が閉じてなくなった。別の送り先に替えて送らないよう、選び直すまで送れなくする */
  const lost = $derived(chosen !== null && !targets.options.some((o) => o.value === chosen));
  const dest = $derived(chosen !== null && !lost ? chosen : targets.initial);
  /** 新しく起動するときは、依頼文を渡してすぐ動き出す（貼るときは Enter を押さない） */
  const starts = $derived(dest.startsWith("new:"));
  const toChief = $derived(dest === CHIEF_DEST && !lost);
  /** チーフへの質問に添える箇所を出している */
  let previewing = $state(false);
  let input: HTMLTextAreaElement;

  onMount(() => input.focus());

  function send() {
    if (comment.trim() && !lost) onsend(comment, dest);
  }

  function queue() {
    if (!comment.trim()) return;
    // 自分で選んだ送り先と、別の worktree のターミナルは覚える（後で別の worktree を選んでも、頼んだ所へ返せるように）
    const elsewhere = targets.options.some((o) => o.value === dest && o.elsewhere);
    // 選んだターミナルが閉じていても、そのまま覚える（まとめて送るときに、選び直すまで別の送り先へ送らないように）
    if (chosen !== null) onqueue?.(comment, { value: chosen, chosen: true });
    else onqueue?.(comment, elsewhere ? { value: dest, chosen: false } : null);
  }

  function onKeydown(e: KeyboardEvent) {
    // Enter で送る。Ctrl+Enter でためる（ためられないところでは何もしない。送るつもりでないものを送らないように）。
    // Shift+Enter は改行（IME の変換を確定する Enter では送らない）
    if (e.key === "Enter" && e.ctrlKey && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      queue();
    } else if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    } else if (e.key === "Escape") {
      e.preventDefault();
      oncancel();
    }
  }
</script>

<div class="note">
  {#if toChief}
    <button
      class="where chip"
      title={tr("質問に添える箇所。押すと送る内容を見られます")}
      aria-expanded={previewing}
      onclick={() => (previewing = !previewing)}
    >
      {rangeLabel(target)}
    </button>
  {:else}
    <span class="where" title={lineLabel(target)}>{lineLabel(target)}</span>
  {/if}
  <textarea
    bind:this={input}
    bind:value={comment}
    rows="1"
    placeholder={onqueue
      ? tr("エージェントへの指示（Enter で送る・Ctrl+Enter でためる・Shift+Enter で改行・Esc でやめる）")
      : tr("エージェントへの指示（Enter で送る・Shift+Enter で改行・Esc でやめる）")}
    spellcheck="false"
    onkeydown={onKeydown}></textarea>
  <select value={lost ? "" : dest} title={tr("送り先")} onchange={(e) => (chosen = e.currentTarget.value)}>
    {#if lost}<option value="" disabled>{tr("選んだターミナルが閉じました。選び直してください")}</option>{/if}
    {#each targets.options as o (o.value)}<option value={o.value}>{o.label}</option>{/each}
  </select>
  <button
    class="send"
    disabled={!comment.trim() || lost}
    title={toChief
      ? tr("差分を出したまま、チーフに質問を渡します")
      : starts
        ? tr("新しいターミナルでエージェントを起動し、この指示を渡します")
        : tr("入力欄に貼ります（Enter は押しません）")}
    onclick={send}
  >
    {toChief ? tr("聞く") : starts ? tr("起動して渡す") : tr("貼る")}
  </button>
  {#if onqueue}
    <button
      disabled={!comment.trim()}
      title={tr("送らずにためておき、後で変更の一覧からまとめて送ります（Ctrl+Enter）")}
      onclick={queue}
    >
      {tr("ためる")}
    </button>
  {/if}
  <button onclick={oncancel}>{tr("やめる")}</button>
  {#if toChief && previewing}<pre class="preview">{chiefExcerpt()}</pre>{/if}
</div>

<style>
  /* 幅が足りないときは折り返す（1 行に詰めると、縮められる入力欄だけが細くなって見えなくなるため） */
  .note {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 6px;
    min-width: 0;
    padding: 4px 8px;
    border-bottom: 1px solid var(--ink-border);
    background: var(--ink-hover);
    font-size: 12px;
  }
  .where {
    flex: none;
    max-width: 40%;
    overflow: hidden;
    color: var(--ink-muted);
    font-family: var(--mono);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* 入力欄は 200 px を下回らない。入らなければ次の行に回り、その行の幅いっぱいに広がる */
  textarea {
    flex: 1 1 200px;
    min-width: min(200px, 100%);
    min-height: 24px;
    max-height: 120px;
    padding: 2px 6px;
    border: 1px solid var(--ink-line);
    border-radius: 6px;
    background: var(--term-bg);
    color: var(--ink-text);
    font: inherit;
    resize: vertical;
    field-sizing: content;
  }
  /* 地が暗いので、ライトでも明るい水色にする（ターミナルのカーソルと同じ） */
  textarea:focus {
    border-color: #7fdcf5;
    outline: none;
  }
  select {
    flex: none;
    max-width: 30%;
    padding: 1px 4px;
    border: 1px solid var(--ink-line);
    border-radius: 6px;
    background: var(--term-bg);
    color: var(--ink-text);
    font-size: 12px;
  }
  button {
    flex: none;
    padding: 0 8px;
    border: 1px solid var(--ink-line);
    border-radius: 6px;
    background: transparent;
    color: var(--ink-text);
    font-size: 12px;
  }
  button:hover:not(:disabled) {
    background: var(--ink-border);
  }
  button:disabled {
    opacity: 0.4;
  }
  button.chip {
    color: var(--ink-text);
    text-align: left;
  }
  .preview {
    flex: 1 0 100%;
    max-height: 240px;
    margin: 0;
    padding: 6px 8px;
    overflow: auto;
    border-radius: 6px;
    background: var(--term-bg);
    font-family: var(--mono);
    white-space: pre;
  }
  button.send:not(:disabled) {
    border-color: #7fdcf5;
    color: #7fdcf5;
  }
</style>
