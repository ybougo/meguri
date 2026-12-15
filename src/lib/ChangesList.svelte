<script lang="ts">
  import { onMount, untrack } from "svelte";
  import FileIcon from "./FileIcon.svelte";
  import { coalesce } from "./poll.svelte";
  import { discardQuestion, gitChanges, joinPath, type Change } from "./files";
  import type { MenuItem } from "./menu";

  interface Props {
    /** git を動かすディストリビューション（null なら既定） */
    gitDistro: string | null;
    /** worktree のパス */
    root: string;
    /** 区画で開いている差分（リポジトリのルートからのパス。目印を付ける） */
    activePath: string | null;
    /** 差分を開く。preview なら仮のタブ（1 回のクリック）、そうでなければ確定（ダブルクリック） */
    ondiff: (change: Change, preview: boolean) => void;
    onopen: (path: string) => void;
    /** 変更を破棄する（確認は済んでいる）。成功したら null、失敗したら理由の 1 行。終わったら一覧を取り直す */
    ondiscard: (change: Change) => Promise<string | null>;
    oncopy: (text: string, what: string) => void;
    onmenu: (e: MouseEvent | KeyboardEvent, items: MenuItem[]) => void;
  }
  let { gitDistro, root, activePath, ondiff, onopen, ondiscard, oncopy, onmenu }: Props = $props();

  let changes = $state<Change[] | null>(null);
  let error = $state("");
  /** 破棄に失敗した理由（次に破棄するか、worktree が変わるまで出す） */
  let failure = $state("");
  /** 最後に出した一覧（取り直したときに変わったかを見る） */
  let lastJson = "";

  const KIND: Record<Change["kind"], string> = {
    M: "変更",
    A: "追加",
    D: "削除",
    R: "名前の変更",
    U: "未追跡",
    C: "競合",
  };

  /** 一覧を取り直す（5 秒ごとの取り直しと重なっても 1 本ずつ。worktree が途中で変わったら読み直す） */
  const load = coalesce(async () => {
    const at = root;
    try {
      const list = await gitChanges(gitDistro, at);
      if (at !== root) return;
      // 変わっていなければ入れ替えない（一覧を描き直さない）
      const json = JSON.stringify(list);
      if (json !== lastJson || changes === null) {
        lastJson = json;
        changes = list;
      }
      error = "";
    } catch (e) {
      error = String(e);
    }
  });

  // worktree が変わったら読み直す（root 以外に依存しないよう untrack する）
  $effect(() => {
    void root;
    untrack(() => {
      changes = null;
      failure = "";
      void load();
    });
  });

  onMount(() => {
    // エージェントが書き換えるので、表示している間は 5 秒ごとに取り直す
    const timer = setInterval(() => document.visibilityState === "visible" && void load(), 5000);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  });

  function split(path: string): [string, string] {
    const i = path.lastIndexOf("/");
    return i < 0 ? [path, ""] : [path.slice(i + 1), path.slice(0, i)];
  }

  function menuFor(c: Change): MenuItem[] {
    const abs = joinPath(root, c.path);
    return [
      { label: "差分を開く", action: () => ondiff(c, false) },
      { label: "ファイルを開く", action: () => onopen(abs), disabled: c.kind === "D" },
      "separator",
      { label: "パスをコピー", action: () => oncopy(abs, "パス") },
      { label: "相対パスをコピー", action: () => oncopy(c.path, "相対パス") },
      "separator",
      {
        label: c.kind === "U" ? "削除…" : "変更を破棄…",
        hint: c.kind === "U" ? "git clean" : c.kind === "A" ? "git rm -f" : "git restore",
        danger: true,
        disabled: discardQuestion(c) === null,
        action: () => void discard(c),
      },
    ];
  }

  async function discard(c: Change) {
    const q = discardQuestion(c);
    if (!q || !confirm(q)) return;
    failure = "";
    failure = (await ondiscard(c)) ?? "";
    await load();
  }
</script>

<div class="changes">
  <div class="head">
    <span class="title">変更 {changes ? changes.length : ""}</span>
    <span class="hint">HEAD との差（未追跡を含む）</span>
    <button class="icon" title="読み直す" onclick={() => load()}>↻</button>
  </div>
  {#if failure}<p class="error" title={failure}>{failure}</p>{/if}
  {#if error}<p class="error" title={error}>{error}</p>{/if}
  <ul>
    {#if changes === null}
      <li class="none">読み込み中…</li>
    {:else if changes.length === 0}
      <li class="none">変更はありません</li>
    {/if}
    {#each changes ?? [] as c (c.path)}
      {@const [name, dir] = split(c.path)}
      <li>
        <div
          class="row"
          class:active={c.path === activePath}
          role="button"
          tabindex="0"
          title={`${c.orig ? `${c.orig} → ` : ""}${c.path}（${KIND[c.kind]}${c.staged ? "・git add 済み" : ""}）。クリックで差分`}
          onclick={() => ondiff(c, true)}
          ondblclick={() => ondiff(c, false)}
          onkeydown={(e) => e.key === "Enter" && ondiff(c, false)}
          oncontextmenu={(e) => onmenu(e, menuFor(c))}
        >
          <FileIcon {name} />
          <span class="name" class:deleted={c.kind === "D"}>{name}</span>
          <span class="dir">{dir}</span>
          <span class="kind k{c.kind}" title={KIND[c.kind]}>{c.kind}</span>
        </div>
      </li>
    {/each}
  </ul>
</div>

<style>
  .changes {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 2px 8px 4px 12px;
  }
  .title {
    font-size: 12px;
    font-weight: 600;
  }
  .hint {
    flex: 1;
    overflow: hidden;
    color: var(--muted);
    font-size: 11px;
    text-overflow: ellipsis;
    white-space: nowrap;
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
    gap: 6px;
    padding: 2px 8px;
    border-radius: 4px;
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
  .name {
    flex: none;
    max-width: 60%;
    overflow: hidden;
    font-size: 13px;
    text-overflow: ellipsis;
  }
  .name.deleted {
    text-decoration: line-through;
    opacity: 0.7;
  }
  .dir {
    flex: 1;
    overflow: hidden;
    color: var(--muted);
    font-size: 11px;
    text-overflow: ellipsis;
  }
  .kind {
    flex: none;
    width: 14px;
    font-family: var(--mono);
    font-size: 12px;
    font-weight: 700;
    text-align: center;
  }
  .kM {
    color: #c98a00;
  }
  .kA,
  .kU {
    color: #2f9e44;
  }
  .kD,
  .kC {
    color: #d64545;
  }
  .kR {
    color: #3b82c4;
  }
  .none {
    padding: 6px 8px;
    color: var(--muted);
    font-size: 12px;
  }
  .error {
    margin: 0 8px 4px;
    overflow: hidden;
    color: #e03131;
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
