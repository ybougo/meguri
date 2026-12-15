<script lang="ts">
  import { tr } from "./i18n.svelte";
  import { askConfirm } from "./confirm.svelte";
  import { onMount, untrack } from "svelte";
  import FileIcon from "./FileIcon.svelte";
  import { coalesce } from "./poll.svelte";
  import { AGENT_CLIS, type AgentCli } from "./agent";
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
    /** エクスプローラーでファイルを選んだ状態にする */
    onreveal: (path: string) => void;
    onmenu: (e: MouseEvent | KeyboardEvent, items: MenuItem[]) => void;
    /** git の操作をしている（stash・pop を押せない） */
    busy: boolean;
    /** 変更を stash する（git stash -u）。git でなければ null。終わったら一覧を取り直す */
    onstash: (() => Promise<boolean>) | null;
    /** この worktree のブランチの stash のうち、いちばん新しいものを pop する。なければ null */
    onpop: (() => Promise<boolean>) | null;
    /** pop する stash の説明 */
    popTitle: string;
    /** conflict の解決を頼む AI の CLI（最後に選んだもの） */
    agentCli: AgentCli;
    onagentcli: (cli: AgentCli) => void;
    /** conflict しているファイル（リポジトリのルートからのパス）の解決を AI に頼む */
    onask: (files: string[]) => void;
  }
  let {
    gitDistro,
    root,
    activePath,
    ondiff,
    onopen,
    ondiscard,
    oncopy,
    onreveal,
    onmenu,
    busy,
    onstash,
    onpop,
    popTitle,
    agentCli,
    onagentcli,
    onask,
  }: Props = $props();

  /** stash・pop を動かし、終わったら一覧を取り直す（確認は出さない。どちらも元に戻せる） */
  async function runStash(op: () => Promise<boolean>) {
    await op();
    await load();
  }

  let changes = $state<Change[] | null>(null);
  /** conflict しているファイル（リポジトリのルートからのパス） */
  const conflicts = $derived((changes ?? []).filter((c) => c.kind === "C").map((c) => c.path));
  let error = $state("");
  /** 破棄に失敗した理由（次に破棄するか、worktree が変わるまで出す） */
  let failure = $state("");
  /** 最後に出した一覧（取り直したときに変わったかを見る） */
  let lastJson = "";

  const KIND: Record<Change["kind"], string> = $derived({
    M: tr("変更"),
    A: tr("追加"),
    D: tr("削除"),
    R: tr("名前の変更"),
    U: "untracked",
    C: "conflict",
  });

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
      { label: tr("差分を開く"), action: () => ondiff(c, false) },
      { label: tr("ファイルを開く"), action: () => onopen(abs), disabled: c.kind === "D" },
      "separator",
      { label: tr("パスをコピー"), action: () => oncopy(abs, tr("パス")) },
      { label: tr("相対パスをコピー"), action: () => oncopy(c.path, tr("相対パス")) },
      { label: tr("エクスプローラーで表示"), action: () => onreveal(abs), disabled: c.kind === "D" },
      "separator",
      {
        label: c.kind === "U" ? tr("削除…") : tr("変更を破棄…"),
        hint: c.kind === "U" ? "git clean" : c.kind === "A" ? "git rm -f" : "git restore",
        danger: true,
        disabled: discardQuestion(c) === null,
        action: () => void discard(c),
      },
    ];
  }

  async function discard(c: Change) {
    const q = discardQuestion(c);
    if (!q || !(await askConfirm(q, { ok: tr(c.kind === "U" ? "削除" : "破棄"), danger: true }))) return;
    failure = "";
    failure = (await ondiscard(c)) ?? "";
    await load();
  }
</script>

<div class="changes">
  <div class="head">
    <span class="title">{tr("変更")} {changes ? changes.length : ""}</span>
    <span class="hint">{tr("HEAD との差（untracked を含む）")}</span>
    {#if onstash}
      <button
        class="text"
        title={tr("変更をすべて stash する（git stash -u。untracked のファイルも）")}
        disabled={busy || !changes || changes.length === 0}
        onclick={() => onstash && void runStash(onstash)}
      >
        stash
      </button>
      <button
        class="text"
        title={onpop
          ? tr("stash を pop する（git stash pop）: {0}", popTitle)
          : tr("このブランチの stash はありません")}
        disabled={busy || !onpop}
        onclick={() => onpop && void runStash(onpop)}
      >
        pop
      </button>
    {/if}
    <button class="icon" title={tr("読み直す")} onclick={() => load()}>↻</button>
  </div>
  {#if conflicts.length > 0}
    <div class="conflict">
      <span class="conflict-label">{tr("conflict {0} 件", conflicts.length)}</span>
      <div class="clis" role="radiogroup" aria-label={tr("頼む AI")}>
        {#each AGENT_CLIS as cli (cli)}
          <button
            role="radio"
            aria-checked={cli === agentCli}
            class:on={cli === agentCli}
            title={tr("{0} に頼む（選んだものを覚えておきます）", cli)}
            onclick={() => onagentcli(cli)}
          >
            {cli}
          </button>
        {/each}
      </div>
      <button
        class="ask"
        title={tr("新しいターミナルで {0} を起動し、conflict しているファイルの解決を頼みます", agentCli)}
        onclick={() => onask(conflicts)}
      >
        {tr("AI に解決を頼む")}
      </button>
    </div>
  {/if}
  {#if failure}<p class="error" title={failure}>{failure}</p>{/if}
  {#if error}<p class="error" title={error}>{error}</p>{/if}
  <ul>
    {#if changes === null}
      <li class="none">{tr("読み込み中…")}</li>
    {:else if changes.length === 0}
      <li class="none">{tr("変更はありません")}</li>
    {/if}
    {#each changes ?? [] as c (c.path)}
      {@const [name, dir] = split(c.path)}
      <li>
        <div
          class="row"
          class:active={c.path === activePath}
          role="button"
          tabindex="0"
          title={tr(
            "{0}{1}（{2}{3}）。クリックで差分",
            c.orig ? `${c.orig} → ` : "",
            c.path,
            KIND[c.kind],
            c.staged ? tr("・git add 済み") : "",
          )}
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
  .conflict {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin: 0 8px 6px 12px;
    padding: 6px 8px;
    border: 1px solid color-mix(in srgb, var(--danger) 45%, transparent);
    border-radius: 6px;
    background: color-mix(in srgb, var(--danger) 8%, transparent);
    font-size: 12px;
  }
  .conflict-label {
    flex: 1;
    font-weight: 600;
  }
  .clis {
    display: flex;
  }
  .clis button {
    padding: 0 6px;
    border: 1px solid var(--border);
    background: transparent;
    color: var(--muted);
    font-size: 11px;
    line-height: 16px;
  }
  .clis button:first-child {
    border-radius: 5px 0 0 5px;
  }
  .clis button:last-child {
    border-left: none;
    border-radius: 0 5px 5px 0;
  }
  .clis button.on {
    background: var(--accent);
    color: var(--accent-text);
    border-color: var(--accent);
  }
  .ask {
    padding: 1px 8px;
    border: none;
    border-radius: 5px;
    background: var(--accent);
    color: var(--accent-text);
    font-size: 12px;
  }
  .text {
    padding: 0 6px;
    border: 1px solid var(--border);
    border-radius: 5px;
    background: transparent;
    color: var(--text);
    font-size: 11px;
    line-height: 16px;
  }
  .text:hover:not(:disabled) {
    background: var(--sidebar-hover);
  }
  .text:disabled {
    color: var(--muted);
    opacity: 0.5;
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
    padding: 6px 8px;
    color: var(--muted);
    font-size: 12px;
  }
  .error {
    margin: 0 8px 4px;
    overflow: hidden;
    color: var(--danger);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
