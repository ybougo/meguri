<script module lang="ts">
  import type { SearchFile, SearchQuery, SearchResult } from "$lib/ipc/files";

  /** 探す場所（リポジトリの選んでいる worktree。git でなければフォルダ） */
  export interface SearchTarget {
    repoId: number;
    /** 見出しに出す名前（リポジトリ › worktree） */
    label: string;
    /** git を動かすディストリビューション（null なら既定） */
    gitDistro: string | null;
    root: string;
  }

  /** 1 つの場所の結果 */
  export interface SearchGroup {
    target: SearchTarget;
    result: SearchResult | null;
    error: string;
  }

  /**
   * 探す文字・条件と結果。モードを切り替えて出し直しても残すよう、持ち主は左の一覧（Sidebar）にする
   * （左の一覧を閉じたら、一緒に消える）
   */
  export interface SearchView {
    text: string;
    caseSensitive: boolean;
    wholeWord: boolean;
    regex: boolean;
    /** 開いているリポジトリすべて（それぞれ選んでいる worktree）を探す */
    allRepos: boolean;
    /** 結果を出している検索（探す文字・条件・場所）。条件や場所が変わったら探し直す */
    searched: string;
    groups: SearchGroup[];
    /** 探している */
    busy: boolean;
    /** たたんだファイル（場所の root とパス） */
    collapsed: string[];
    /** 選んだ行（最後にフォーカスを置いた・開いた、ファイルの見出しか一致した行のキー）。印を付ける */
    selected: string;
    /** 置換の欄を出している */
    replaceOpen: boolean;
    /** 置き換える文字 */
    replace: string;
    /** 置き換えている */
    replacing: boolean;
  }

  export function newSearchView(): SearchView {
    return {
      text: "",
      caseSensitive: false,
      wholeWord: false,
      regex: false,
      allRepos: false,
      searched: "",
      groups: [],
      busy: false,
      collapsed: [],
      selected: "",
      replaceOpen: false,
      replace: "",
      replacing: false,
    };
  }

  /** 打ち終わるのを待つ時間（打つたびに wsl.exe を起動しないように） */
  const DEBOUNCE_MS = 300;

  /**
   * いちばん新しい検索の番号（遅れて届いた前の検索の結果で、表示を上書きしない）。モードを切り替えて出し直した後に
   * 前の検索の結果が届くこともあるので、部品の外で持つ
   */
  let seq = 0;
  /** 動いている検索の番号（なければ 0） */
  let running = 0;
</script>

<script lang="ts">
  import Spinner from "$lib/components/common/Spinner.svelte";
  import { tr } from "$lib/i18n/i18n.svelte";
  import { tick, untrack } from "svelte";
  import FileIcon from "$lib/components/common/FileIcon.svelte";
  import { searchText } from "$lib/ipc/files";
  import { eregToJs, highlightPattern, isSearchable, matchRanges, previewSegments } from "$lib/domain/search";
  import { replaceBlockers, replacePattern } from "$lib/domain/replace";
  import { joinPath, splitPath } from "$lib/domain/paths";
  import { onItemKey, type MenuItem } from "$lib/domain/menu";
  import type { FindQuery } from "$lib/domain/find";

  interface Props {
    /** 探す場所（allRepos なら開いているリポジトリすべて、でなければ今のリポジトリだけ） */
    targets: SearchTarget[];
    /** 開いているリポジトリが 2 つ以上ある（すべてを探す切り替えを出す） */
    multiRepo: boolean;
    /**
     * ファイルを開いてその行に移る。preview なら仮のタブ（1 回のクリック）。find は探した語（開いたファイルで強調し、
     * 行の一致を選ぶ）
     */
    onopen: (repoId: number, path: string, line: number, preview: boolean, find: FindQuery) => void;
    oncopy: (text: string, what: string) => void;
    onreveal: (repoId: number, path: string) => void;
    onmenu: (e: MouseEvent | KeyboardEvent, items: MenuItem[]) => void;
    /** 入力欄にフォーカスを移す（Ctrl+Shift+F のたびに増える） */
    focusRequest: number;
    view: SearchView;
    /**
     * 結果を置き換える（確かめるのも置き換えるのも呼ぶ側。groups は置き換える場所ごとのファイルと行）。終わったら探し直す
     */
    onreplace: (
      groups: { target: SearchTarget; files: (SearchFile & { only?: number })[] }[],
      pattern: RegExp,
      replacement: string,
    ) => Promise<void>;
  }
  let {
    targets,
    multiRepo,
    onopen,
    oncopy,
    onreveal,
    onmenu,
    focusRequest,
    view = $bindable(),
    onreplace,
  }: Props = $props();

  /**
   * 置き換える（all ならすべての結果、file ならそのファイル、hit ならその行）。置き換えている間と、結果が今の条件の
   * ものでない（打ち終わるのを待っている・探している）ときはしない
   */
  async function replace(scope: { all: true } | { group: SearchGroup; file: SearchFile; line?: number }) {
    const replacing = replaceWith;
    if (!replacing || view.replacing || view.busy || view.searched !== wanted || !wanted) return;
    const picked =
      "all" in scope
        ? view.groups.filter((g) => g.result).map((g) => ({ target: g.target, files: g.result!.files }))
        : [
            {
              target: scope.group.target,
              files: [scope.line === undefined ? scope.file : { ...scope.file, only: scope.line }],
            },
          ];
    if (picked.every((g) => g.files.length === 0)) return;
    view.replacing = true;
    try {
      await onreplace(picked, replacing, view.replace);
    } finally {
      view.replacing = false;
    }
    await search();
  }

  let input = $state<HTMLInputElement>();

  const query = $derived<SearchQuery>({
    text: view.text,
    case_sensitive: view.caseSensitive,
    whole_word: view.wholeWord,
    regex: view.regex,
  });
  /**
   * 今の条件と場所の検索（これが結果を出している検索と違えば探し直す）。場所にはリポジトリも含める（閉じて同じ場所を
   * 開き直したら、結果が指すリポジトリはもうないので探し直す）
   */
  const wanted = $derived(
    isSearchable(view.text) ? JSON.stringify({ query, at: targets.map((t) => [t.repoId, t.gitDistro, t.root]) }) : "",
  );
  const pattern = $derived(highlightPattern(query));
  /**
   * 置き換えに使う正規表現（{@link replacePattern}。検索と同じ所に一致すると言えない検索では null で、置き換えられない）
   */
  const replaceWith = $derived(replacePattern(query));
  const noReplace = $derived(replaceWith === null);
  /** 置き換えられない検索で、変える設定（「Aa をオンに」など） */
  const blockers = $derived(
    replaceBlockers(query)
      .map((b) => (b === "case" ? tr("Aa をオンに") : b === "word" ? tr("ab をオフに") : tr(".* をオフに")))
      .join(tr("、")),
  );
  const hitCount = $derived(
    view.groups.reduce((n, g) => n + (g.result?.files.reduce((m, f) => m + f.hits.length, 0) ?? 0), 0),
  );
  const fileCount = $derived(view.groups.reduce((n, g) => n + (g.result?.files.length ?? 0), 0));
  const truncated = $derived(view.groups.some((g) => g.result?.truncated));

  /** 打ち終わるのを待っている検索 */
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** 今の条件と場所で探す（Enter・↻ では、結果を残したまま同じ条件で探し直す） */
  async function search() {
    clearTimeout(timer);
    const key = wanted;
    const id = ++seq;
    view.searched = key;
    if (!key) {
      view.groups = [];
      view.busy = false;
      return;
    }
    const q = { ...query };
    const at = [...targets];
    view.busy = true;
    running = id;
    const groups = await Promise.all(
      at.map(async (target): Promise<SearchGroup> => {
        try {
          return { target, result: await searchText(target.gitDistro, target.root, q), error: "" };
        } catch (e) {
          return { target, result: null, error: String(e) };
        }
      }),
    );
    if (running === id) running = 0;
    if (id !== seq) return;
    view.groups = groups;
    view.collapsed = [];
    view.busy = false;
  }

  // 条件や場所が変わったら、前の結果を消し、動いている検索の結果も捨てて（遅れて届いても出さない）、打ち終わるのを
  // 待って探し直す。出し直したときは、結果が今の条件のものなら探さない（待っている間に閉じた検索は探し直す）
  $effect(() => {
    const key = wanted;
    untrack(() => {
      const stale = key !== view.searched;
      if (!stale && !(view.busy && running !== seq)) return;
      seq++;
      view.searched = key;
      view.groups = [];
      view.collapsed = [];
      view.selected = "";
      view.busy = !!key;
      clearTimeout(timer);
      if (key) timer = setTimeout(() => void search(), DEBOUNCE_MS);
    });
  });
  $effect(() => () => clearTimeout(timer));

  // 出したときと Ctrl+Shift+F で入力欄に移り、文字を選ぶ（続けて打てば置き換わる）
  $effect(() => {
    void focusRequest;
    void tick().then(() => {
      input?.focus();
      input?.select();
    });
  });

  function onKey(e: KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault();
      void search();
    } else if (e.key === "Escape" && view.text) {
      e.preventDefault();
      view.text = "";
    }
  }

  /** ファイルの見出しの行のキー（ほかのディストリビューションの同じパスと分けるよう、リポジトリも含める） */
  function fileKey(g: SearchGroup, path: string): string {
    return `${g.target.repoId}\0${g.target.root}\0${path}`;
  }

  let listEl = $state<HTMLUListElement>();

  /** 一致した行のキー */
  function hitKey(fileKey: string, line: number): string {
    return `${fileKey}\0${line}`;
  }

  /** 一致した行を開き、選んだ行として印を付ける。preview なら仮のタブ */
  function openHit(key: string, repoId: number, path: string, line: number, preview: boolean) {
    view.selected = key;
    const find = {
      text: query.regex ? eregToJs(query.text) : query.text,
      caseSensitive: query.case_sensitive,
      wholeWord: query.whole_word,
      regex: query.regex,
    };
    onopen(repoId, path, line, preview, find);
  }

  /**
   * ↑↓ で結果の前後の行（ファイルの見出しと一致した行）にフォーカスを移す。一致した行に移ったら、その行を仮のタブで開く
   * （フォーカスは一覧に残すので、続けて ↑↓ で次の一致に進める）。修飾キー付き（Ctrl+Shift+↑↓ の worktree の切り替えなど）と
   * ↑↓ でないときは false
   */
  function moveFocus(e: KeyboardEvent): boolean {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return false;
    if (e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return false;
    e.preventDefault();
    const rows = [...(listEl?.querySelectorAll<HTMLElement>(".file, .hit") ?? [])];
    const next = rows[rows.indexOf(e.currentTarget as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1)];
    if (!next) return true;
    next.focus();
    if (next.classList.contains("hit")) next.click();
    return true;
  }

  function toggle(key: string) {
    view.collapsed = view.collapsed.includes(key) ? view.collapsed.filter((k) => k !== key) : [...view.collapsed, key];
  }

  /** 右クリックのメニュー。line はファイルを開いたときに移る一致した行（見出しなら最初の一致） */
  function fileMenu(g: SearchGroup, path: string, line: number): MenuItem[] {
    const abs = joinPath(g.target.root, path);
    const key = hitKey(fileKey(g, path), line);
    return [
      { label: tr("ファイルを開く"), action: () => openHit(key, g.target.repoId, abs, line, false) },
      "separator",
      { label: tr("パスをコピー"), action: () => oncopy(abs, tr("パス")) },
      { label: tr("相対パスをコピー"), action: () => oncopy(path, tr("相対パス")) },
      { label: tr("エクスプローラーで表示"), action: () => onreveal(g.target.repoId, abs) },
    ];
  }

  function summary(): string {
    if (view.busy && view.groups.length === 0) return tr("検索中…");
    if (!view.searched) return "";
    if (hitCount === 0) return tr("一致するものはありません");
    return tr("{0} 件（{1} ファイル）", hitCount, fileCount);
  }
</script>

{#snippet option(on: boolean, label: string, title: string, set: () => void)}
  <button class="opt" class:on role="switch" aria-checked={on} {title} onclick={set}>{label}</button>
{/snippet}

<div class="search">
  <div class="query">
    <!-- 置換の欄の開閉は、ファイル内の検索と同じく左端の ▸ / ▾ で -->
    <div class="inputs">
      <button
        class="replace-toggle"
        title={tr("置換")}
        aria-label={tr("置換")}
        aria-expanded={view.replaceOpen}
        onclick={() => (view.replaceOpen = !view.replaceOpen)}
      >
        {view.replaceOpen ? "▾" : "▸"}
      </button>
      <div class="fields">
        <div class="field">
          <input
            bind:this={input}
            bind:value={view.text}
            onkeydown={onKey}
            placeholder={tr("検索（Enter で探し直す）")}
            spellcheck="false"
            autocomplete="off"
          />
          {@render option(view.caseSensitive, "Aa", tr("大文字と小文字を区別する"), () => {
            view.caseSensitive = !view.caseSensitive;
          })}
          {@render option(view.wholeWord, "ab", tr("単語単位で探す"), () => (view.wholeWord = !view.wholeWord))}
          {@render option(view.regex, ".*", tr("正規表現（POSIX の拡張正規表現）"), () => (view.regex = !view.regex))}
        </div>
        {#if view.replaceOpen}
          <div class="field replace">
            <input
              bind:value={view.replace}
              placeholder={tr("置き換える文字")}
              aria-describedby={noReplace && blockers ? "replace-note" : undefined}
              title={noReplace
                ? tr(
                    "置き換えられるのは、正規表現でも単語単位でもなく、大文字と小文字を区別する（Aa をオンにした）検索だけです（検索と置換で一致する範囲が違うことがあるため）",
                  )
                : ""}
              spellcheck="false"
              autocomplete="off"
              onkeydown={(e) => {
                if (e.key === "Enter" && e.ctrlKey && !e.isComposing) {
                  e.preventDefault();
                  void replace({ all: true });
                }
              }}
            />
            <button
              class="opt"
              title={tr("すべての結果を置き換える（Ctrl+Enter。確かめてから置き換えます）")}
              disabled={hitCount === 0 || view.replacing || view.busy || noReplace}
              onclick={() => void replace({ all: true })}
            >
              {tr("すべて置換")}
            </button>
          </div>
          <!-- 置き換えられない理由は、欄の下に折り返して出す（狭い幅でも、文字を入れた後も読めるように） -->
          {#if noReplace && blockers}
            <p class="replace-note" id="replace-note">{tr("この検索は置き換えられません（{0}）", blockers)}</p>
          {/if}
        {/if}
      </div>
    </div>
    <div class="head">
      <span class="summary" class:busy={view.busy}>
        {#if view.busy}<Spinner />{/if}
        {summary()}
      </span>
      {#if multiRepo}
        <label class="all" title={tr("開いているリポジトリすべて（それぞれ選んでいる worktree）を探す")}>
          <input type="checkbox" bind:checked={view.allRepos} />
          {tr("すべてのリポジトリ")}
        </label>
      {/if}
      <button class="icon" title={tr("探し直す")} disabled={!wanted} onclick={() => void search()}>↻</button>
    </div>
    {#if truncated}
      <p class="note">{tr("多すぎるので、場所ごとに先頭の 2000 行だけを出しています")}</p>
    {/if}
  </div>

  <ul bind:this={listEl}>
    {#each view.groups as g (g.target.root + g.target.repoId)}
      {#if view.groups.length > 1}
        <li class="repo" title={g.target.root}>{g.target.label}</li>
      {/if}
      {#if g.error}<li class="error" title={g.error}>{g.error}</li>{/if}
      {#each g.result?.files ?? [] as f (f.path)}
        {@const key = fileKey(g, f.path)}
        {@const open = !view.collapsed.includes(key)}
        {@const [name, dir] = splitPath(f.path)}
        {@const abs = joinPath(g.target.root, f.path)}
        <li>
          <div
            class="file"
            class:selected={view.selected === key}
            role="button"
            tabindex="0"
            aria-expanded={open}
            title={f.path}
            onfocus={() => (view.selected = key)}
            onclick={() => toggle(key)}
            onkeydown={(e) =>
              moveFocus(e) ||
              onItemKey(
                e,
                () => toggle(key),
                () => onmenu(e, fileMenu(g, f.path, f.hits[0].line)),
              )}
            oncontextmenu={(e) => onmenu(e, fileMenu(g, f.path, f.hits[0].line))}
          >
            <span class="twisty">{open ? "▾" : "▸"}</span>
            <FileIcon {name} />
            <span class="name">{name}</span>
            <span class="dir">{dir}</span>
            <span class="count">{f.hits.length}</span>
            {#if view.replaceOpen}
              <button
                class="replace-one"
                title={tr("このファイルの結果を置き換える")}
                disabled={view.replacing || view.busy || noReplace}
                onkeydown={(e) => e.stopPropagation()}
                onclick={(e) => {
                  e.stopPropagation();
                  void replace({ group: g, file: f });
                }}
              >
                ⇄
              </button>
            {/if}
          </div>
          {#if open}
            <ul class="hits">
              {#each f.hits as h (h.line)}
                {@const hk = hitKey(key, h.line)}
                <li>
                  <div
                    class="hit"
                    class:selected={view.selected === hk}
                    role="button"
                    tabindex="0"
                    title={tr("{0} 行目。クリックで開く", h.line)}
                    onfocus={() => (view.selected = hk)}
                    onclick={() => openHit(hk, g.target.repoId, abs, h.line, true)}
                    ondblclick={() => openHit(hk, g.target.repoId, abs, h.line, false)}
                    onkeydown={(e) =>
                      moveFocus(e) ||
                      onItemKey(
                        e,
                        () => openHit(hk, g.target.repoId, abs, h.line, false),
                        () => onmenu(e, fileMenu(g, f.path, h.line)),
                      )}
                    oncontextmenu={(e) => onmenu(e, fileMenu(g, f.path, h.line))}
                  >
                    <span class="line">{h.line}</span>
                    <!-- 一致した文字の前後に空白が入らないよう、1 行のまま書く -->
                    <!-- prettier-ignore -->
                    <span class="text">{#each previewSegments(h.text, matchRanges(h.text, pattern)) as s, i (i)}{#if s.match}<mark>{s.text}</mark>{:else}{s.text}{/if}{/each}{#if h.clipped}…{/if}</span>
                    {#if view.replaceOpen}
                      <button
                        class="replace-one"
                        title={tr("この行を置き換える")}
                        disabled={view.replacing || view.busy || noReplace}
                        onkeydown={(e) => e.stopPropagation()}
                        onclick={(e) => {
                          e.stopPropagation();
                          void replace({ group: g, file: f, line: h.line });
                        }}
                      >
                        ⇄
                      </button>
                    {/if}
                  </div>
                </li>
              {/each}
            </ul>
          {/if}
        </li>
      {/each}
    {/each}
  </ul>
</div>

<style>
  .search {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }
  .query {
    padding: 0 10px 4px 4px;
  }
  .inputs {
    display: flex;
    gap: 2px;
  }
  .replace-note {
    margin: 2px 0 0 4px;
    color: var(--muted);
    font-size: 11px;
    overflow-wrap: anywhere;
  }
  /* 押しやすいよう、検索の欄と同じ高さで幅も取る */
  .replace-toggle {
    flex: none;
    align-self: flex-start;
    width: 22px;
    height: 28px;
    padding: 0;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
    font-size: 15px;
  }
  .replace-toggle:hover {
    background: var(--sidebar-hover);
    color: var(--text);
  }
  .fields {
    flex: 1;
    min-width: 0;
  }
  .field {
    display: flex;
    align-items: center;
    gap: 2px;
    padding-right: 3px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--panel);
  }
  .field:focus-within {
    border-color: var(--accent);
  }
  .field input {
    flex: 1;
    min-width: 0;
    padding: 4px 8px;
    border: none;
    background: transparent;
    color: var(--text);
    font-size: 13px;
    outline: none;
  }
  /* フォーカスは外の枠の色で出すので、入力欄そのものには輪を付けない（欄の中で Aa の左に輪が見えないように） */
  .field input:focus {
    box-shadow: none;
  }
  .field.replace {
    margin-top: 4px;
  }
  /* 隠していても Tab でフォーカスできるよう、visibility ではなく透明度で隠す */
  .replace-one {
    flex: none;
    margin-left: auto;
    padding: 0 6px;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: var(--muted);
    font-size: 14px;
    line-height: 18px;
    opacity: 0;
  }
  /* 行にマウスを乗せたとき・行やボタンにフォーカスがあるときに出す（Tab で行からボタンに移れるように） */
  .file:hover .replace-one,
  .hit:hover .replace-one,
  .file:focus-within .replace-one,
  .hit:focus-within .replace-one {
    opacity: 1;
  }
  .replace-one:hover:not(:disabled) {
    background: var(--sidebar-hover);
    color: var(--accent);
  }
  .opt {
    flex: none;
    padding: 0 4px;
    border: 1px solid transparent;
    border-radius: 4px;
    background: transparent;
    color: var(--muted);
    font-family: var(--mono);
    font-size: 11px;
    line-height: 16px;
  }
  .opt:hover:not(:disabled) {
    color: var(--text);
  }
  /* 押せないとき（置き換えられない検索・結果がないなど）は薄く出す（押しても何も起きないように見えないよう） */
  .opt:disabled {
    cursor: default;
    opacity: 0.4;
  }
  .file:hover .replace-one:disabled,
  .hit:hover .replace-one:disabled,
  .file:focus-within .replace-one:disabled,
  .hit:focus-within .replace-one:disabled {
    cursor: default;
    opacity: 0.4;
  }
  .opt.on {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 18%, transparent);
    color: var(--text);
  }
  /* 件数・検索中の行は、左を検索の欄の文字とそろえる（左の ▸ の幅と、欄の中の余白の分を空ける） */
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 8px;
    margin-top: 4px;
    padding-left: 33px;
  }
  /* 狭いときも件数が読めるよう、消えるほどには縮めない（入らなければ次の行に回る） */
  .summary {
    flex: 1 1 auto;
    min-width: 7em;
    overflow: hidden;
    color: var(--muted);
    font-size: 11px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* 探している間（動かさずに色だけ変える） */
  .summary.busy {
    color: var(--accent);
  }
  .all {
    display: flex;
    align-items: center;
    gap: 3px;
    color: var(--muted);
    font-size: 11px;
    white-space: nowrap;
  }
  .all input {
    margin: 0;
  }
  .icon {
    padding: 0 6px;
    border: none;
    background: transparent;
    color: var(--muted);
    font-size: 14px;
  }
  .icon:hover:not(:disabled) {
    color: var(--text);
  }
  .note {
    margin: 4px 0 0;
    padding-left: 33px;
    color: var(--warn);
    font-size: 11px;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .search > ul {
    flex: 1;
    padding: 0 6px 8px;
    overflow-y: auto;
  }
  .repo {
    position: sticky;
    top: 0;
    z-index: 1;
    padding: 4px 8px 2px;
    overflow: hidden;
    background: var(--sidebar);
    font-size: 12px;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .file,
  .hit {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 1px 8px;
    border-radius: 6px;
    cursor: pointer;
    white-space: nowrap;
    /* ボタンとして押すものなので、ドラッグやダブルクリックで文字を選ばない（パスは右クリックの「コピー」で取る） */
    user-select: none;
  }
  .file:hover:not(.selected),
  .hit:hover:not(.selected) {
    background: var(--sidebar-hover);
  }
  .file:focus,
  .hit:focus {
    outline: none;
  }
  /* 一覧にフォーカスがある間はその行に、一覧の外では最後に選んだ行に、左端の印を付ける */
  .file:focus,
  .hit:focus,
  .search > ul:not(:focus-within) .selected {
    background: var(--panel);
    box-shadow: inset 2px 0 0 var(--accent);
  }
  /* 開閉の印（小さいと中黒に見えるので、ファイルの木と同じくらいの大きさにする） */
  .twisty {
    flex: none;
    width: 16px;
    color: var(--muted);
    font-size: 15px;
    line-height: 1;
    text-align: center;
  }
  /* 狭い幅でも右端の数と置換のボタンが収まるよう、名前は残りの幅に合わせて省く */
  .name {
    flex: 0 1 auto;
    min-width: 0;
    max-width: 60%;
    overflow: hidden;
    font-size: 13px;
    text-overflow: ellipsis;
  }
  .dir {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    color: var(--muted);
    font-size: 11px;
    text-overflow: ellipsis;
  }
  .count {
    flex: none;
    min-width: 16px;
    padding: 0 4px;
    border-radius: 8px;
    background: var(--sidebar-hover);
    color: var(--muted);
    font-size: 10px;
    line-height: 15px;
    text-align: center;
  }
  .hit {
    padding-left: 26px;
  }
  .line {
    flex: none;
    min-width: 24px;
    color: var(--muted);
    font-family: var(--mono);
    font-size: 11px;
    text-align: right;
  }
  .text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    font-family: var(--mono);
    font-size: 12px;
    text-overflow: ellipsis;
  }
  mark {
    border-radius: 2px;
    background: color-mix(in srgb, var(--accent) 35%, transparent);
    color: inherit;
  }
  .error {
    margin: 2px 8px 4px;
    overflow: hidden;
    color: var(--danger);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
