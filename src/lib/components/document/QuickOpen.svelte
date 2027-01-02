<script module lang="ts">
  /** worktree ごとのファイルの一覧（30 秒は使い回す。画面の描き直しには使わない） */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const cache = new Map<string, { at: number; files: string[] }>();
  /**
   * worktree ごとの、いちばん新しい取得の番号。遅れて届いた前の取得の一覧で、使い回す一覧を上書きしない
   * （ダイアログを閉じて開き直した後に届くこともあるので、ダイアログの外で持つ）
   */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const latest = new Map<string, number>();
  let requests = 0;
</script>

<script lang="ts">
  import Spinner from "$lib/components/common/Spinner.svelte";
  import { tr } from "$lib/i18n/i18n.svelte";
  import { tick } from "svelte";
  import FileIcon from "$lib/components/common/FileIcon.svelte";
  import PickerDialog from "$lib/components/common/PickerDialog.svelte";
  import { listFiles } from "$lib/ipc/files";
  import { splitPath } from "$lib/domain/paths";

  interface Props {
    /** git を動かすディストリビューション（null なら既定） */
    gitDistro: string | null;
    /** worktree のパス */
    root: string;
    /** WSL に git がないと分かっている（使い回した一覧は出さず、問い合わせ直して理由を出す。変われば取り直す） */
    gitMissing: boolean;
    /** 選んだ。path はルートからのパス（/ で始まれば絶対パス） */
    onpick: (path: string, line: number | null) => void;
    onclose: () => void;
  }
  let { gitDistro, root, gitMissing, onpick, onclose }: Props = $props();

  const LIMIT = 100;
  let files = $state.raw<string[] | null>(null);
  let error = $state("");
  let query = $state("");
  let index = $state(0);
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
    // 日本語入力の変換中のキー（確定の Enter・候補の ↑↓）は入力欄に任せる。Esc は PickerDialog が受ける
    if (e.isComposing) return;
    if (e.key === "Enter") {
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

  /** このダイアログで最後に頼んだ取得（遅れて届いた前の取得の結果で、表示を上書きしない） */
  let request = 0;

  /**
   * 一覧を取る。`fresh` なら使い回さずに問い合わせ直し、届くまで前の候補を消しておく（git がないと分かった後に、
   * 古い一覧から開けないように）
   */
  function load(fresh: boolean) {
    const key = `${gitDistro ?? ""}:${root}`;
    if (fresh) {
      cache.delete(key);
      files = null;
      error = "";
      index = 0;
    }
    const hit = cache.get(key);
    const id = ++requests;
    request = id;
    if (hit && Date.now() - hit.at < 30_000) {
      files = hit.files;
      error = "";
      return;
    }
    latest.set(key, id);
    listFiles(gitDistro, root)
      .then((f) => {
        if (latest.get(key) === id) cache.set(key, { at: Date.now(), files: f });
        if (id !== request) return;
        files = f;
        error = "";
      })
      .catch((e: unknown) => {
        if (id !== request) return;
        error = String(e);
        files = [];
      });
  }

  // 開いたときに取り、開いている間に git の有無が変わったら（git を入れた・見つからなくなった）取り直す。
  // git がないと分かっているときは、使い回した一覧を出さずに問い合わせ直して理由を出す
  let loadedMissing: boolean | null = null;
  $effect(() => {
    const missing = gitMissing;
    if (missing === loadedMissing) return;
    const first = loadedMissing === null;
    loadedMissing = missing;
    load(missing || !first);
  });
</script>

<PickerDialog label={tr("ファイルを開く")} oncancel={onclose}>
  <input
    bind:value={query}
    onkeydown={onKey}
    placeholder={tr("ファイル名で絞り込み（例: user_ctrl、app/models/user.rb:120、/ から始めると絶対パス）")}
    spellcheck="false"
    autocomplete="off"
  />
  {#if error}<p class="error">{error}</p>{/if}
  <ul bind:this={list}>
    {#if files === null}
      <li class="none"><Spinner /> {tr("読み込み中…")}</li>
    {:else if results.length === 0 && !error}
      <li class="none">
        {parsed.text.startsWith("/") ? tr("Enter で絶対パスのファイルを開きます") : tr("一致するファイルはありません")}
      </li>
    {/if}
    {#each results as f, i (f)}
      {@const [name, dir] = splitPath(f)}
      <li>
        <button class:sel={i === index} onclick={() => pick(f)} tabindex="-1" onpointermove={() => (index = i)}>
          <FileIcon {name} />
          <span class="name">{name}</span>
          <span class="dir">{dir}</span>
        </button>
      </li>
    {/each}
  </ul>
  <p class="foot">
    {#if files}<span>{tr("{0} 件", files.length)}</span>{/if}
    <span><kbd>↑↓</kbd> {tr("選ぶ")}</span>
    <span><kbd>Enter</kbd> {tr("開く")}</span>
    <span><kbd>Esc</kbd> {tr("閉じる")}</span>
    <span><code>{tr(":行番号")}</code> {tr("でその行へ")}</span>
  </p>
</PickerDialog>

<style>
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
  .error {
    margin: 0 8px 4px;
    color: var(--danger);
    font-size: 12px;
  }
</style>
