<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import { onMount, untrack } from "svelte";
  import FileIcon from "$lib/components/common/FileIcon.svelte";
  import { coalesce } from "$lib/state/poll.svelte";
  import { filtersOffText } from "$lib/state/repos.svelte";
  import { AGENT_CLIS, type AgentCli } from "$lib/domain/agent";
  import { gitBranchChanges, gitChanges, type Change } from "$lib/ipc/files";
  import { changeKindLabel, discardQuestion, type ChangesScope, type DiffBase } from "$lib/domain/changes";
  import { joinPath, splitPath } from "$lib/domain/paths";
  import type { MenuItem } from "$lib/domain/menu";

  interface Props {
    /** git を動かすディストリビューション（null なら既定） */
    gitDistro: string | null;
    /** worktree のパス */
    root: string;
    /** 区画で開いている差分（リポジトリのルートからのパス。目印を付ける） */
    activePath: string | null;
    /**
     * 差分を開く。preview なら仮のタブ（1 回のクリック）、そうでなければ確定（ダブルクリック）。
     * base は比べる相手（HEAD との差なら null）
     */
    ondiff: (change: Change, preview: boolean, base: DiffBase | null) => void;
    onopen: (path: string) => void;
    /** 対象を確認して変更を破棄する。失敗したら理由の 1 行を返す */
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
    /** エージェントに頼むときに起動する CLI（最後に選んだもの） */
    agentCli: AgentCli;
    onagentcli: (cli: AgentCli) => void;
    /** conflict しているファイル（リポジトリのルートからのパス）の解決を AI に頼む */
    onask: (files: string[]) => void;
    /** 比べるもの（bind: で渡す。モードを切り替えても残すため） */
    scope: ChangesScope;
    /** リポジトリの設定の filter を止めて調べている（中身が同じでも変更ありと出ることがある） */
    filtersOff: boolean;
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
    scope = $bindable(),
    filtersOff,
  }: Props = $props();

  /** stash・pop を動かし、終わったら一覧を取り直す（確認は出さない。どちらも元に戻せる） */
  async function runStash(op: () => Promise<boolean>) {
    await op();
    await load();
  }

  let changes = $state<Change[] | null>(null);
  /** conflict しているファイル（リポジトリのルートからのパス） */
  /**
   * HEAD との差（今の git の状態）。stash できるか・conflict があるかは、表示している比べるものによらずこれで決める
   * （分岐点との差では、分岐点まで戻した変更は出ず、conflict も M に見えるため）
   */
  let headChanges = $state<Change[] | null>(null);
  /** HEAD との差を取りに行った回数。届いた応答がいちばん新しい取得のものでなければ捨てる（古い状態に戻さない） */
  let headSeq = 0;
  const conflicts = $derived((headChanges ?? []).filter((c) => c.kind === "C").map((c) => c.path));
  let error = $state("");
  /** 破棄に失敗した理由（次に破棄するか、worktree が変わるまで出す） */
  let failure = $state("");
  let lastJson = "";
  /** ブランチの変更で比べた相手（分岐点）。比べる相手が見つからなければ null */
  let base = $state<DiffBase | null>(null);
  /** ブランチの変更で、比べる相手のブランチが見つからなかった */
  let noBase = $state(false);

  /** 一覧を取り直す（5 秒ごとの取り直しと重なっても 1 本ずつ。worktree や比べるものが途中で変わったら読み直す） */
  const load = coalesce(async () => {
    const at = root;
    const sc = scope;
    try {
      // HEAD との差は、届いた時点で反映する（stash・conflict の操作はこちらで決めるので、分岐点との差の
      // 応答待ちや失敗に巻き込まない）
      const seq = ++headSeq;
      const headP = gitChanges(gitDistro, at);
      const branchP = sc === "branch" ? gitBranchChanges(gitDistro, at) : null;
      void headP.then(
        (head) => {
          if (seq !== headSeq || at !== root) return;
          if (JSON.stringify(head) !== JSON.stringify(headChanges)) headChanges = head;
        },
        () => {},
      );
      let list: Change[];
      if (branchP === null) {
        list = await headP;
        if (at !== root || sc !== scope) return;
      } else {
        const got = await branchP;
        if (at !== root || sc !== scope) return;
        noBase = got === null;
        base = got && (base?.rev === got.merge_base ? base : { rev: got.merge_base, label: got.base });
        list = got?.changes ?? [];
      }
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

  // worktree か比べるものが変わったら読み直す（ほかに依存しないよう untrack する）
  $effect(() => {
    void root;
    void scope;
    untrack(() => {
      changes = null;
      headChanges = null;
      base = null;
      noBase = false;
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

  /** 差分で比べる相手。HEAD との差なら null */
  function diffBase(): DiffBase | null {
    return scope === "branch" ? base : null;
  }

  /** 差分を開く。アプリで扱えない名前（表示だけの項目）と submodule（中身を見られない）は開かない */
  function openDiff(c: Change, preview: boolean) {
    if (!c.display_only && !c.submodule) ondiff(c, preview, diffBase());
  }

  function rowTitle(c: Change): string {
    if (c.submodule) {
      return tr("{0}（submodule・{1}）。中身の確認や破棄はターミナルで行ってください", c.path, changeKindLabel(c.kind));
    }
    if (c.display_only) {
      return tr(
        "{0}（{1}）。この名前はアプリでは開けません。ターミナルで操作してください",
        c.path,
        changeKindLabel(c.kind),
      );
    }
    return tr(
      "{0}{1}（{2}{3}）。クリックで差分",
      c.orig ? `${c.orig} → ` : "",
      c.path,
      changeKindLabel(c.kind),
      c.staged ? tr("・git add 済み") : "",
    );
  }

  function menuFor(c: Change): MenuItem[] {
    const abs = joinPath(root, c.path);
    // submodule は差分も破棄もアプリでは扱わないので、場所の操作だけを出す
    if (c.submodule) {
      return [
        { label: tr("パスをコピー"), action: () => oncopy(abs, tr("パス")) },
        { label: tr("相対パスをコピー"), action: () => oncopy(c.path, tr("相対パス")) },
        { label: tr("エクスプローラーで表示"), action: () => onreveal(abs), disabled: c.kind === "D" },
      ];
    }
    return [
      { label: tr("差分を開く"), action: () => ondiff(c, false, diffBase()) },
      { label: tr("ファイルを開く"), action: () => onopen(abs), disabled: c.kind === "D" },
      "separator",
      { label: tr("パスをコピー"), action: () => oncopy(abs, tr("パス")) },
      { label: tr("相対パスをコピー"), action: () => oncopy(c.path, tr("相対パス")) },
      { label: tr("エクスプローラーで表示"), action: () => onreveal(abs), disabled: c.kind === "D" },
      // 破棄は HEAD に戻す操作なので、ブランチの変更では出さない
      ...(scope === "branch" ? [] : discardItems(c)),
    ];
  }

  function discardItems(c: Change): MenuItem[] {
    const openedRoot = root;
    const openedDistro = gitDistro;
    return [
      "separator",
      {
        label: c.kind === "U" ? tr("削除…") : tr("変更を破棄…"),
        hint: c.kind === "U" ? "git clean" : c.kind === "A" ? "git rm -f" : "git restore",
        danger: true,
        disabled: busy || discardQuestion(c) === null,
        action: () => {
          if (root === openedRoot && gitDistro === openedDistro && scope === "head") void discard(c);
        },
      },
    ];
  }

  async function discard(c: Change) {
    failure = "";
    failure = (await ondiscard(c)) ?? "";
    await load();
  }
</script>

<div class="changes">
  <div class="head">
    <span class="title">{tr("変更")} {changes ? changes.length : ""}</span>
    <div class="scope" role="tablist" aria-label={tr("比べるもの")}>
      <button
        role="tab"
        aria-selected={scope === "head"}
        class:on={scope === "head"}
        title={tr("HEAD との差（コミットしていない変更。untracked を含む）")}
        onclick={() => (scope = "head")}
      >
        HEAD
      </button>
      <button
        role="tab"
        aria-selected={scope === "branch"}
        class:on={scope === "branch"}
        title={tr("既定のブランチとの分岐点からの差（このブランチでコミットしたものと、コミットしていない変更）")}
        onclick={() => (scope = "branch")}
      >
        {tr("ブランチ")}
      </button>
    </div>
    {#if scope === "head"}
      <span class="hint">{tr("HEAD との差（untracked を含む）")}</span>
    {:else if base}
      <span class="hint" title={base.rev}>{tr("{0} との分岐点 {1} から", base.label, base.rev.slice(0, 7))}</span>
    {:else}
      <span class="hint"></span>
    {/if}
    {#if onstash}
      <button
        class="text"
        title={tr("変更をすべて stash する（git stash -u。untracked のファイルも）")}
        disabled={busy || !headChanges || headChanges.length === 0}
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
  {#if filtersOff}
    <p class="note" title={filtersOffText()}>{tr("filter を止めて調べています")}</p>
  {/if}
  {#if scope === "branch" && noBase}
    <p class="error" title={tr("origin/HEAD・origin/main・main などを探しました")}>
      {tr("比べるブランチが見つかりません")}
    </p>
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
      {@const [name, dir] = splitPath(c.path)}
      <li>
        <div
          class="row"
          class:active={c.path === activePath}
          role="button"
          tabindex="0"
          class:inert={c.display_only || c.submodule}
          title={rowTitle(c)}
          onclick={() => openDiff(c, true)}
          ondblclick={() => openDiff(c, false)}
          onkeydown={(e) => e.key === "Enter" && openDiff(c, false)}
          oncontextmenu={(e) => {
            if (c.display_only) e.preventDefault();
            else onmenu(e, menuFor(c));
          }}
        >
          <FileIcon {name} />
          <span class="name" class:deleted={c.kind === "D"}>{name}</span>
          <span class="dir">{dir}</span>
          <span class="kind k{c.kind}" title={changeKindLabel(c.kind)}>{c.kind}</span>
        </div>
      </li>
    {/each}
  </ul>
</div>

<style>
  .note {
    margin: 0 8px 4px 12px;
    font-size: 11px;
    color: var(--muted);
  }
  /* アプリで扱えない名前と submodule は、開けないので、あることだけを示す */
  .row.inert {
    cursor: default;
    opacity: 0.6;
  }
  .changes {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }
  /* 左の一覧が狭いときは、説明から縮めて消し、それでも入らなければボタンを次の行に回す */
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 8px;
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
  .scope {
    display: flex;
    flex: none;
  }
  .scope button {
    padding: 0 6px;
    border: 1px solid var(--border);
    background: transparent;
    color: var(--muted);
    font-size: 11px;
    line-height: 16px;
  }
  .scope button:first-child {
    border-radius: 5px 0 0 5px;
  }
  .scope button:last-child {
    border-left: none;
    border-radius: 0 5px 5px 0;
  }
  .scope button.on {
    background: var(--panel);
    color: var(--text);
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
