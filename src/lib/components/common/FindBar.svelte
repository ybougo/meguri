<!-- 検索のバー（ターミナルの出力・ファイルの表示で共通）。置いた所（position: relative）の右上に重ねる -->
<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import { tick, untrack } from "svelte";
  import type { FindOptions, FindQuery, FindResults } from "$lib/domain/find";

  interface Props {
    /** Ctrl+F を押したときに選んでいた 1 行。入力欄に入れる（空なら入力欄の文字を変えない） */
    seed: string;
    /** seed と一緒に入れる条件（今探している語の条件。なければ条件は変えない） */
    seedOptions?: FindOptions | null;
    /** Ctrl+F の後に届いた選択。Ctrl+F の後に打っていなければ入れ替える（打った文字は消さない） */
    late: string;
    /** 全文検索の結果を開き、エディタで強調した語と条件。入力欄にフォーカスを移さずに表示を合わせる */
    current?: FindQuery | null;
    results: FindResults | null;
    /** 探す。backward なら前へ。incremental なら今の一致から広げる（打っている間） */
    onfind: (text: string, options: FindOptions, backward: boolean, incremental: boolean) => void;
    onreplace?: (replacement: string, all: boolean) => void;
    onclose: () => void;
    /** 入力欄にフォーカスを移す（Ctrl+F のたびに増える） */
    focusRequest: number;
    placeholder: string;
  }
  let {
    seed,
    seedOptions = null,
    late,
    current = null,
    results,
    onfind,
    onreplace,
    onclose,
    focusRequest,
    placeholder,
  }: Props = $props();

  let text = $state("");
  let acceptLate = false;
  let focusedRequest: number | undefined;
  let options = $state<FindOptions>({ caseSensitive: false, wholeWord: false, regex: false });
  let input = $state<HTMLInputElement>();
  let replacing = $state(false);
  let replacement = $state("");

  // 開いたときと Ctrl+F のたびに、選んでいた文字を入れ、入力欄に移って文字を選ぶ（続けて打てば置き換わる）
  $effect(() => {
    if (focusedRequest === focusRequest) return;
    focusedRequest = focusRequest;
    untrack(() => {
      acceptLate = !seed;
      if (!seed) return;
      text = seed;
      if (seedOptions) options = { ...seedOptions };
      onfind(text, { ...options }, false, true);
    });
    void tick().then(() => {
      input?.focus();
      input?.select();
    });
  });

  $effect(() => {
    const s = late;
    untrack(() => {
      if (!s || !acceptLate) return;
      acceptLate = false;
      text = s;
      onfind(text, { ...options }, false, true);
      // 続けて打てば置き換わるよう選んでおく
      void tick().then(() => input?.select());
    });
  });

  $effect(() => {
    if (!current) return;
    const { text: query, caseSensitive, wholeWord, regex } = current;
    acceptLate = false;
    text = query;
    options = { caseSensitive, wholeWord, regex };
  });

  function updateFind() {
    acceptLate = false;
    onfind(text, { ...options }, false, true);
  }

  function edit(e: Event & { currentTarget: HTMLInputElement }) {
    text = e.currentTarget.value;
    updateFind();
  }

  function toggleOption(option: keyof FindOptions) {
    options[option] = !options[option];
    updateFind();
  }

  function find(backward: boolean) {
    acceptLate = false;
    onfind(text, { ...options }, backward, false);
  }

  /** バーのボタンにフォーカスがあっても、Esc で閉じ、Ctrl+F で入力欄に戻る */
  function onButtonKey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      onclose();
    } else if (isFindKey(e)) {
      // WebView のページ内検索を出さない
      e.preventDefault();
      input?.focus();
      input?.select();
    }
  }

  function isFindKey(e: KeyboardEvent): boolean {
    return e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === "f";
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === "Enter" || e.key === "F3") {
      e.preventDefault();
      find(e.shiftKey);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onclose();
    } else if (isFindKey(e)) {
      // WebView のページ内検索を出さず、入力欄の文字を選び直す
      e.preventDefault();
      input?.select();
    }
  }

  function countLabel(): string {
    if (!text) return "";
    if (!results || results.count === 0) return tr("結果なし");
    if (results.more) return tr("{0} 件以上", results.count);
    if (results.index < 0) return tr("{0} 件", results.count);
    return `${results.index + 1}/${results.count}`;
  }
</script>

{#snippet option(on: boolean, label: string, title: string, set: () => void)}
  <button class="opt" class:on role="switch" aria-checked={on} {title} onclick={set} onkeydown={onButtonKey}>
    {label}
  </button>
{/snippet}

<div class="find" role="search">
  <div class="row">
    {#if onreplace}
      <button
        class="nav"
        title={tr("置換")}
        aria-label={tr("置換")}
        aria-expanded={replacing}
        onkeydown={onButtonKey}
        onclick={() => (replacing = !replacing)}
      >
        {replacing ? "▾" : "▸"}
      </button>
    {/if}
    <input
      bind:this={input}
      value={text}
      oninput={edit}
      onkeydown={onKey}
      {placeholder}
      spellcheck="false"
      autocomplete="off"
    />
    {@render option(options.caseSensitive, "Aa", tr("大文字と小文字を区別する"), () => toggleOption("caseSensitive"))}
    {@render option(options.wholeWord, "ab", tr("単語単位で探す"), () => toggleOption("wholeWord"))}
    {@render option(options.regex, ".*", tr("正規表現"), () => toggleOption("regex"))}
    <span class="count" class:none={!!text && (!results || results.count === 0)}>{countLabel()}</span>
    <button
      class="nav"
      onkeydown={onButtonKey}
      title={tr("前へ（Shift+Enter）")}
      disabled={!text}
      onclick={() => find(true)}
    >
      ↑
    </button>
    <button
      class="nav"
      onkeydown={onButtonKey}
      title={tr("次へ（Enter）")}
      disabled={!text}
      onclick={() => find(false)}
    >
      ↓
    </button>
    <button class="nav" onkeydown={onButtonKey} title={tr("閉じる（Esc）")} onclick={onclose}>×</button>
  </div>
  {#if replacing && onreplace}
    <div class="row">
      <input
        bind:value={replacement}
        aria-label={tr("置換後の文字列")}
        placeholder={tr("置換後の文字列")}
        spellcheck="false"
        autocomplete="off"
        onkeydown={(e) => {
          if (e.key === "Enter" && !e.isComposing) {
            e.preventDefault();
            onreplace?.(replacement, false);
          } else onButtonKey(e);
        }}
      />
      <button
        class="replace"
        onkeydown={onButtonKey}
        disabled={!results?.count}
        onclick={() => onreplace?.(replacement, false)}
      >
        {tr("置換")}
      </button>
      <button
        class="replace"
        onkeydown={onButtonKey}
        disabled={!results?.count}
        onclick={() => onreplace?.(replacement, true)}
      >
        {tr("すべて置換")}
      </button>
    </div>
  {/if}
</div>

<style>
  /* ターミナルの右上（スクロールバーにかからない位置）に重ねる */
  .find {
    position: absolute;
    top: 6px;
    right: 18px;
    z-index: 10;
    display: flex;
    flex-direction: column;
    gap: 3px;
    max-width: calc(100% - 36px);
    padding: 3px 4px;
    border: 1px solid var(--ink-border);
    border-radius: 8px;
    background: var(--term-bg);
    box-shadow: 0 4px 14px rgb(0 0 0 / 35%);
    color: var(--ink-text);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  input {
    flex: 1 1 180px;
    min-width: 60px;
    padding: 2px 6px;
    border: 1px solid var(--ink-border);
    border-radius: 5px;
    background: transparent;
    color: var(--ink-text);
    font-size: 12px;
    outline: none;
  }
  input:focus {
    border-color: var(--accent);
  }
  .opt,
  .nav,
  .replace {
    flex: none;
    padding: 0 4px;
    border: 1px solid transparent;
    border-radius: 4px;
    background: transparent;
    color: var(--ink-muted);
    font-size: 11px;
    line-height: 18px;
  }
  .opt {
    font-family: var(--mono);
  }
  .nav {
    font-size: 13px;
  }
  .opt:hover,
  .nav:hover:not(:disabled),
  .replace:hover:not(:disabled) {
    background: var(--ink-hover);
    color: var(--ink-text);
  }
  .nav:disabled,
  .replace:disabled {
    opacity: 0.4;
  }
  .replace {
    white-space: nowrap;
  }
  .opt.on {
    border-color: var(--accent);
    color: var(--ink-text);
  }
  .count {
    flex: none;
    min-width: 44px;
    padding: 0 4px;
    color: var(--ink-muted);
    font-size: 11px;
    text-align: center;
    white-space: nowrap;
  }
  .count.none {
    color: var(--ink-danger);
  }
</style>
