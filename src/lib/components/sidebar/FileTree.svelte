<script module lang="ts">
  import { SvelteSet } from "svelte/reactivity";
  /**
   * worktree ごとの、開いているディレクトリ（モードを切り替えても残す）。
   * 入れ物は画面の描き直しに使わない（中の SvelteSet が描き直しのきっかけになる）
   */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const expandedByRoot = new Map<string, SvelteSet<string>>();

  function expandedOf(root: string): SvelteSet<string> {
    let set = expandedByRoot.get(root);
    if (!set) {
      set = new SvelteSet();
      expandedByRoot.set(root, set);
    }
    return set;
  }
</script>

<script lang="ts">
  import Spinner from "$lib/components/common/Spinner.svelte";
  import { tr } from "$lib/i18n/i18n.svelte";
  import { onMount, untrack } from "svelte";
  import { SvelteMap } from "svelte/reactivity";
  import FileIcon from "$lib/components/common/FileIcon.svelte";
  import { coalesce } from "$lib/state/poll.svelte";
  import { gitChanges, listDir, type Change, type DirEntry } from "$lib/ipc/files";
  import { changeKindLabel } from "$lib/domain/changes";
  import { joinPath, keepPicked, relPath } from "$lib/domain/paths";
  import type { MenuItem } from "$lib/domain/menu";

  interface Props {
    /** アプリのエディタで保存した回数（増えたら、定期的な取り直しを待たずに読み直す） */
    savedTick?: number;
    /** UNC で読むので、既定のディストリビューションでも名前を渡す */
    distro: string;
    /** worktree（フォルダ）のパス */
    root: string;
    /** git の worktree なら、git を動かすディストリビューション（null なら既定）。git でなければ undefined */
    gitDistro: string | null | undefined;
    /** 区画で開いているファイル（目印を付ける） */
    activePath: string | null;
    /** ファイルを開く。preview なら仮のタブ（1 回のクリック）、そうでなければ確定（ダブルクリック） */
    onopen: (path: string, preview: boolean) => void;
    oncopy: (text: string, what: string) => void;
    /** エクスプローラーで開く。select ならファイルを選んだ状態にする */
    onreveal: (path: string, select: boolean) => void;
    onmenu: (e: MouseEvent | KeyboardEvent, items: MenuItem[]) => void;
  }
  let { savedTick = 0, distro, root, gitDistro, activePath, onopen, oncopy, onreveal, onmenu }: Props = $props();

  /** ディレクトリの中身。読み込み中は "loading"、失敗したらエラーの文 */
  const entries = new SvelteMap<string, DirEntry[] | "loading" | { error: string }>();
  /** フォルダごとに一度に描く行の数（大きなフォルダを開いても、画面が固まらないように） */
  const PAGE = 1000;
  /** 続きを表示したフォルダで、描いている行の数 */
  const shownCounts = new SvelteMap<string, number>();
  /** 読み込み中のディレクトリ（同じディレクトリを重ねて読まない。描き直しには使わない） */
  let inflight: Record<string, true> = {};

  const expanded = $derived(expandedOf(root));

  /** 最後にクリック・右クリックした行（開かないフォルダや、右クリックしただけの行も、選んだことが分かるように） */
  let picked = $state<string | null>(null);

  async function loadDir(dir: string) {
    if (inflight[dir]) return;
    inflight[dir] = true;
    if (!entries.has(dir)) entries.set(dir, "loading");
    try {
      const list = await listDir(distro, dir);
      if (inflight[dir]) {
        entries.set(dir, list);
        // 選んだ行か、そこへ至るフォルダが消えていたら（削除・名前の変更）、開いているファイルの行を選んだ行に戻す
        picked = keepPicked(picked, dir, list);
      }
    } catch (e) {
      if (inflight[dir]) {
        entries.set(dir, { error: String(e) });
        picked = keepPicked(picked, dir, null);
      }
    } finally {
      delete inflight[dir];
    }
  }

  function toggle(dir: string) {
    if (expanded.has(dir)) {
      expanded.delete(dir);
      // 閉じたフォルダの中の行を選んでいたら、そのフォルダを選んだ行にする（見えない行を選んだままにしない）
      if (picked?.startsWith(`${dir}/`)) picked = dir;
    } else {
      expanded.add(dir);
      void loadDir(dir);
    }
  }

  /**
   * 変更のあるファイルとディレクトリ（root からのパス → 変更の種類）。ディレクトリには、中の変更のうち
   * いちばん目立たせるものを付ける（変更のあるディレクトリにも色を付ける）
   */
  let marks = $state(new Map<string, Change["kind"]>());
  /** 最後に取った変更の一覧（変わっていなければ描き直さない） */
  let lastJson = "";

  /** ディレクトリに付ける順（conflict がいちばん目立つ） */
  const RANK: Record<Change["kind"], number> = { C: 5, M: 4, D: 3, R: 2, A: 1, U: 1 };

  function buildMarks(changes: Change[]): Map<string, Change["kind"]> {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- 作ってから $state に入れ替えるだけ
    const map = new Map<string, Change["kind"]>();
    for (const c of changes) {
      map.set(c.path, c.kind);
      for (let i = c.path.lastIndexOf("/"); i > 0; i = c.path.lastIndexOf("/", i - 1)) {
        const dir = c.path.slice(0, i);
        const had = map.get(dir);
        if (had && RANK[had] >= RANK[c.kind]) continue;
        map.set(dir, c.kind);
      }
    }
    return map;
  }

  /** 変更の一覧を取り直す（git でなければ何もしない。worktree が途中で変わったら捨てる） */
  const loadMarks = coalesce(async () => {
    const at = root;
    const git = gitDistro;
    if (git === undefined) return;
    const list = await gitChanges(git, at).catch(() => null);
    if (at !== root || list === null) return;
    const json = JSON.stringify(list);
    if (json === lastJson) return;
    lastJson = json;
    marks = buildMarks(list);
  });

  function markOf(path: string): Change["kind"] | undefined {
    const rel = relPath(root, path);
    return rel === path ? undefined : marks.get(rel);
  }

  /** 開いているディレクトリと変更の一覧を読み直す（表示はそのままで、読めたら差し替える） */
  function refresh() {
    void loadDir(root);
    for (const dir of expanded) void loadDir(dir);
    void loadMarks();
  }

  // worktree が変わったら読み直す。読み直しの中で entries を読み書きするので、root 以外に依存しないよう untrack する
  $effect(() => {
    void root;
    untrack(() => {
      entries.clear();
      shownCounts.clear();
      picked = null;
      inflight = {};
      marks = new Map();
      lastJson = "";
      refresh();
    });
  });

  // アプリで保存したら、定期的な取り直しを待たずに読み直す
  let seenTick = untrack(() => savedTick);
  $effect(() => {
    const tick = savedTick;
    if (tick === seenTick) return;
    seenTick = tick;
    untrack(() => void loadMarks());
  });

  onMount(() => {
    const onFocus = () => refresh();
    window.addEventListener("focus", onFocus);
    // エージェントが書き換えるので、変更の色は表示している間 5 秒ごとに取り直す
    const timer = setInterval(() => document.visibilityState === "visible" && void loadMarks(), 5000);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  });

  function activate(path: string, dir: boolean) {
    picked = path;
    if (dir) toggle(path);
    else onopen(path, true);
  }

  function menuFor(path: string, dir: boolean): MenuItem[] {
    return [
      ...(dir ? [] : [{ label: tr("開く"), action: () => onopen(path, false) }, "separator" as const]),
      { label: tr("パスをコピー"), action: () => oncopy(path, tr("パス")) },
      {
        label: tr("相対パスをコピー"),
        action: () => oncopy(relPath(root, path), tr("相対パス")),
      },
      "separator",
      dir
        ? { label: tr("エクスプローラーで開く"), action: () => onreveal(path, false) }
        : { label: tr("エクスプローラーで表示"), action: () => onreveal(path, true) },
    ];
  }
</script>

{#snippet tree(dir: string, depth: number)}
  {@const list = entries.get(dir)}
  {#if list === "loading" || list === undefined}
    <li class="none" style:padding-left="{depth * 14 + 22}px"><Spinner /> {tr("読み込み中…")}</li>
  {:else if "error" in list}
    <li class="none error" style:padding-left="{depth * 14 + 22}px" title={list.error}>{list.error}</li>
  {:else}
    {@const count = shownCounts.get(dir) ?? PAGE}
    {#each list.slice(0, count) as e (e.name)}
      {@const path = joinPath(dir, e.name)}
      {@const mark = markOf(path)}
      <li>
        <div
          class="row"
          class:active={path === activePath}
          class:picked={path === picked}
          role="treeitem"
          tabindex="0"
          aria-selected={path === (picked ?? activePath)}
          aria-expanded={e.dir ? expanded.has(path) : undefined}
          style:padding-left="{depth * 14 + 6}px"
          title={mark ? `${path}（${changeKindLabel(mark)}）` : path}
          onclick={() => activate(path, e.dir)}
          ondblclick={() => !e.dir && onopen(path, false)}
          onkeydown={(ev) => ev.key === "Enter" && (e.dir ? toggle(path) : onopen(path, false))}
          oncontextmenu={(ev) => {
            picked = path;
            onmenu(ev, menuFor(path, e.dir));
          }}
        >
          <span class="chev" aria-hidden="true">{e.dir ? (expanded.has(path) ? "▾" : "▸") : ""}</span>
          <FileIcon name={e.name} dir={e.dir} open={e.dir && expanded.has(path)} />
          <span class="name k{mark ?? ''}" class:dir={e.dir}>{e.name}</span>
          {#if mark}
            <span class="mark k{mark}" class:dot={e.dir} aria-hidden="true">{e.dir ? "●" : mark}</span>
          {/if}
        </div>
      </li>
      {#if e.dir && expanded.has(path)}
        {@render tree(path, depth + 1)}
      {/if}
    {/each}
    {#if list.length > count}
      <li class="none" style:padding-left="{depth * 14 + 22}px">
        <button onclick={() => shownCounts.set(dir, count + PAGE)}>
          {tr("続きを表示（残り {0} 件）", list.length - count)}
        </button>
      </li>
    {/if}
    {#if list.length === 0}<li class="none" style:padding-left="{depth * 14 + 22}px">{tr("（空）")}</li>{/if}
  {/if}
{/snippet}

<div class="files">
  <div class="head">
    <span class="root" title={root}>{root}</span>
    <button class="icon" title={tr("読み直す")} onclick={() => refresh()}>↻</button>
  </div>
  <ul role="tree">
    {@render tree(root, 0)}
  </ul>
</div>

<style>
  .files {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px 4px 12px;
  }
  .root {
    flex: 1;
    overflow: hidden;
    color: var(--muted);
    font-family: var(--mono);
    font-size: 11px;
    text-overflow: ellipsis;
    white-space: nowrap;
    direction: rtl;
    text-align: left;
  }
  .icon {
    padding: 0 6px;
    border: none;
    background: transparent;
    color: var(--muted);
    font-size: 14px;
  }
  .icon:hover {
    color: var(--text);
  }
  ul {
    flex: 1;
    margin: 0;
    padding: 0 6px 8px;
    overflow-y: auto;
    list-style: none;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 1px 6px;
    border-radius: 6px;
    cursor: pointer;
    white-space: nowrap;
    /* ボタンとして押すものなので、ドラッグやダブルクリックで文字を選ばない（パスは右クリックの「コピー」で取る） */
    user-select: none;
  }
  .row:hover {
    background: var(--sidebar-hover);
  }
  .row.active {
    background: var(--panel);
    box-shadow: inset 0 0 0 1px var(--border);
  }
  .row.picked {
    background: color-mix(in srgb, var(--accent) 16%, transparent);
  }
  /* フォーカスの枠はブラウザの既定（白い太い枠）を使わず、選んだ色の付いていない行だけ細い線で囲む */
  .row:focus {
    outline: none;
  }
  .row:focus-visible:not(.picked) {
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  .chev {
    flex: none;
    width: 14px;
    color: var(--muted);
    font-size: 11px;
  }
  .name {
    overflow: hidden;
    font-size: 13px;
    text-overflow: ellipsis;
  }
  .name.dir {
    font-weight: 600;
  }
  /* 変更の色（変更の一覧と同じ） */
  .mark {
    flex: none;
    margin-left: auto;
    padding-left: 6px;
    font-family: var(--mono);
    font-size: 11px;
    font-weight: 700;
  }
  .mark.dot {
    font-size: 8px;
  }
  .kM {
    color: var(--modified);
  }
  .kA,
  .kU {
    color: var(--added);
  }
  .kD,
  .kC {
    color: var(--deleted);
  }
  .kR {
    color: var(--renamed);
  }
  .none {
    padding: 2px 6px;
    color: var(--muted);
    font-size: 12px;
  }
  .error {
    overflow: hidden;
    color: var(--danger);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
