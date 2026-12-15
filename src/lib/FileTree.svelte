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
  import { tr } from "./i18n.svelte";
  import { onMount, untrack } from "svelte";
  import { SvelteMap } from "svelte/reactivity";
  import FileIcon from "./FileIcon.svelte";
  import { joinPath, listDir, type DirEntry } from "./files";
  import type { MenuItem } from "./menu";

  interface Props {
    /** UNC で読むので、既定のディストリビューションでも名前を渡す */
    distro: string;
    /** worktree（フォルダ）のパス */
    root: string;
    /** 区画で開いているファイル（目印を付ける） */
    activePath: string | null;
    /** ファイルを開く。preview なら仮のタブ（1 回のクリック）、そうでなければ確定（ダブルクリック） */
    onopen: (path: string, preview: boolean) => void;
    oncopy: (text: string, what: string) => void;
    onmenu: (e: MouseEvent | KeyboardEvent, items: MenuItem[]) => void;
  }
  let { distro, root, activePath, onopen, oncopy, onmenu }: Props = $props();

  /** ディレクトリの中身。読み込み中は "loading"、失敗したらエラーの文 */
  const entries = new SvelteMap<string, DirEntry[] | "loading" | { error: string }>();
  /** 読み込み中のディレクトリ（同じディレクトリを重ねて読まない。描き直しには使わない） */
  let inflight: Record<string, true> = {};

  const expanded = $derived(expandedOf(root));

  async function loadDir(dir: string) {
    if (inflight[dir]) return;
    inflight[dir] = true;
    if (!entries.has(dir)) entries.set(dir, "loading");
    try {
      const list = await listDir(distro, dir);
      if (inflight[dir]) entries.set(dir, list);
    } catch (e) {
      if (inflight[dir]) entries.set(dir, { error: String(e) });
    } finally {
      delete inflight[dir];
    }
  }

  function toggle(dir: string) {
    if (expanded.has(dir)) {
      expanded.delete(dir);
    } else {
      expanded.add(dir);
      void loadDir(dir);
    }
  }

  /** 開いているディレクトリを読み直す（表示はそのままで、読めたら差し替える） */
  function refresh() {
    void loadDir(root);
    for (const dir of expanded) void loadDir(dir);
  }

  // worktree が変わったら読み直す。読み直しの中で entries を読み書きするので、root 以外に依存しないよう untrack する
  $effect(() => {
    void root;
    untrack(() => {
      entries.clear();
      inflight = {};
      refresh();
    });
  });

  onMount(() => {
    const onFocus = () => refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  });

  function activate(path: string, dir: boolean) {
    if (dir) toggle(path);
    else onopen(path, true);
  }

  function menuFor(path: string, dir: boolean): MenuItem[] {
    return [
      ...(dir ? [] : [{ label: tr("開く"), action: () => onopen(path, false) }, "separator" as const]),
      { label: tr("パスをコピー"), action: () => oncopy(path, tr("パス")) },
      {
        label: tr("相対パスをコピー"),
        action: () => oncopy(path.slice(root.replace(/\/+$/, "").length + 1), tr("相対パス")),
      },
    ];
  }
</script>

{#snippet tree(dir: string, depth: number)}
  {@const list = entries.get(dir)}
  {#if list === "loading" || list === undefined}
    <li class="none" style:padding-left="{depth * 14 + 22}px">{tr("読み込み中…")}</li>
  {:else if "error" in list}
    <li class="none error" style:padding-left="{depth * 14 + 22}px" title={list.error}>{list.error}</li>
  {:else}
    {#each list as e (e.name)}
      {@const path = joinPath(dir, e.name)}
      <li>
        <div
          class="row"
          class:active={path === activePath}
          role="treeitem"
          tabindex="0"
          aria-selected={path === activePath}
          aria-expanded={e.dir ? expanded.has(path) : undefined}
          style:padding-left="{depth * 14 + 6}px"
          title={path}
          onclick={() => activate(path, e.dir)}
          ondblclick={() => !e.dir && onopen(path, false)}
          onkeydown={(ev) => ev.key === "Enter" && (e.dir ? toggle(path) : onopen(path, false))}
          oncontextmenu={(ev) => onmenu(ev, menuFor(path, e.dir))}
        >
          <span class="chev" aria-hidden="true">{e.dir ? (expanded.has(path) ? "▾" : "▸") : ""}</span>
          <FileIcon name={e.name} dir={e.dir} open={e.dir && expanded.has(path)} />
          <span class="name" class:dir={e.dir}>{e.name}</span>
        </div>
      </li>
      {#if e.dir && expanded.has(path)}
        {@render tree(path, depth + 1)}
      {/if}
    {/each}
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
  }
  .row:hover {
    background: var(--sidebar-hover);
  }
  .row.active {
    background: var(--panel);
    box-shadow: inset 0 0 0 1px var(--border);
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
