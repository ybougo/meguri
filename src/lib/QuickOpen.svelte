<script module lang="ts">
  /** worktree ごとのファイルの一覧（30 秒は使い回す。画面の描き直しには使わない） */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const cache = new Map<string, { at: number; files: string[] }>();
</script>

<script lang="ts">
  import { tr } from "./i18n.svelte";
  import { onMount, tick } from "svelte";
  import FileIcon from "./FileIcon.svelte";
  import { listFiles } from "./files";

  interface Props {
    /** git を動かすディストリビューション（null なら既定） */
    gitDistro: string | null;
    /** worktree のパス */
    root: string;
    /** 選んだ。path はルートからのパス（/ で始まれば絶対パス） */
    onpick: (path: string, line: number | null) => void;
    onclose: () => void;
  }
  let { gitDistro, root, onpick, onclose }: Props = $props();

  const LIMIT = 100;
  let files = $state<string[] | null>(null);
  let error = $state("");
  let query = $state("");
  let index = $state(0);
  let input: HTMLInputElement;
  let list = $state<HTMLUListElement>();

  /** `path:12` の行番号を分ける */
  const parsed = $derived.by(() => {
    const m = /^(.*?):(\d+)(?::\d+)?$/.exec(query.trim());
    return m ? { text: m[1], line: Number(m[2]) } : { text: query.trim(), line: null };
  });

  /**
   * あいまいな一致の点数（大きいほど良い）。一致しなければ null。
   * 文字が順に含まれていればよい。ファイル名の中・続けての一致・区切りの直後を高くする
   */
  function score(path: string, q: string): number | null {
    if (!q) return 0;
    const p = path.toLowerCase();
    const base = p.lastIndexOf("/") + 1;
    let s = 0;
    let at = 0;
    let prev = -2;
    for (const ch of q) {
      const i = p.indexOf(ch, at);
      if (i < 0) return null;
      s += 1;
      if (i === prev + 1) s += 3;
      if (i >= base) s += 2;
      if (i === 0 || "/._-".includes(p[i - 1])) s += 2;
      prev = i;
      at = i + 1;
    }
    return s - p.length * 0.01;
  }

  const results = $derived.by(() => {
    if (!files) return [];
    const q = parsed.text.toLowerCase().replace(/\s+/g, "");
    if (!q) return files.slice(0, LIMIT);
    const scored: [string, number][] = [];
    for (const f of files) {
      const s = score(f, q);
      if (s !== null) scored.push([f, s]);
    }
    scored.sort((a, b) => b[1] - a[1]);
    return scored.slice(0, LIMIT).map(([f]) => f);
  });

  $effect(() => {
    void query;
    index = 0;
  });

  function pick(path?: string) {
    const target = path ?? results[index] ?? (parsed.text.startsWith("/") ? parsed.text : undefined);
    if (!target) return;
    onpick(target, parsed.line);
  }

  async function onKey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      onclose();
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = results.length;
      if (n === 0) return;
      index = (index + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
      await tick();
      list?.querySelector(".sel")?.scrollIntoView({ block: "nearest" });
    }
  }

  onMount(() => {
    input.focus();
    const hit = cache.get(root);
    if (hit && Date.now() - hit.at < 30_000) {
      files = hit.files;
      return;
    }
    listFiles(gitDistro, root)
      .then((f) => {
        cache.set(root, { at: Date.now(), files: f });
        files = f;
      })
      .catch((e) => {
        error = String(e);
        files = [];
      });
  });

  function split(path: string): [string, string] {
    const i = path.lastIndexOf("/");
    return i < 0 ? [path, ""] : [path.slice(i + 1), path.slice(0, i)];
  }
</script>

<div class="backdrop" role="presentation" onpointerdown={(e) => e.target === e.currentTarget && onclose()}>
  <div class="box" role="dialog" aria-label={tr("ファイルを開く")}>
    <input
      bind:this={input}
      bind:value={query}
      onkeydown={onKey}
      placeholder={tr("ファイル名で絞り込み（例: user_ctrl、app/models/user.rb:120、/ から始めると絶対パス）")}
      spellcheck="false"
      autocomplete="off"
    />
    {#if error}<p class="error">{error}</p>{/if}
    <ul bind:this={list}>
      {#if files === null}
        <li class="none">{tr("読み込み中…")}</li>
      {:else if results.length === 0 && !error}
        <li class="none">
          {parsed.text.startsWith("/")
            ? tr("Enter で絶対パスのファイルを開きます")
            : tr("一致するファイルはありません")}
        </li>
      {/if}
      {#each results as f, i (f)}
        {@const [name, dir] = split(f)}
        <li>
          <button class:sel={i === index} onclick={() => pick(f)} onpointermove={() => (index = i)}>
            <FileIcon {name} />
            <span class="name">{name}</span>
            <span class="dir">{dir}</span>
          </button>
        </li>
      {/each}
    </ul>
    <p class="foot">
      {files ? tr("{0} 件", files.length) : ""}
      {tr("・ ↑↓ で選び Enter で開く ・ Esc で閉じる ・")} <code>{tr(":行番号")}</code>
      {tr("でその行へ")}
    </p>
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 40;
    display: flex;
    justify-content: center;
    padding-top: 10vh;
    background: rgb(0 0 0 / 20%);
  }
  .box {
    display: flex;
    flex-direction: column;
    width: min(720px, 90vw);
    max-height: 70vh;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--panel);
    box-shadow: 0 16px 40px var(--shadow);
  }
  input {
    margin: 8px;
    padding: 6px 10px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg);
    color: var(--text);
    font-size: 14px;
  }
  ul {
    flex: 1;
    margin: 0;
    padding: 0 4px 4px;
    overflow-y: auto;
    list-style: none;
  }
  li button {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 3px 8px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--text);
    text-align: left;
    white-space: nowrap;
  }
  li button.sel {
    background: var(--accent);
    color: var(--accent-text);
  }
  .name {
    flex: none;
    font-size: 13px;
  }
  .dir {
    overflow: hidden;
    color: var(--muted);
    font-size: 12px;
    text-overflow: ellipsis;
  }
  li button.sel .dir {
    color: inherit;
    opacity: 0.8;
  }
  .none {
    padding: 8px;
    color: var(--muted);
    font-size: 12px;
  }
  .error {
    margin: 0 8px 4px;
    color: var(--danger);
    font-size: 12px;
  }
  .foot {
    margin: 0;
    padding: 4px 10px 6px;
    border-top: 1px solid var(--border);
    color: var(--muted);
    font-size: 11px;
  }
</style>
