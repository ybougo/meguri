<script lang="ts">
  import Spinner from "$lib/components/common/Spinner.svelte";
  import { tr } from "$lib/i18n/i18n.svelte";
  import { onMount, untrack } from "svelte";
  import FileIcon from "$lib/components/common/FileIcon.svelte";
  import { coalesce } from "$lib/state/poll.svelte";
  import { filtersOffText } from "$lib/state/repos.svelte";
  import { AGENT_CLIS, type AgentCli } from "$lib/domain/agent";
  import { fileStamp, gitBranchChanges, gitChanges, type Change } from "$lib/ipc/files";
  import type { Reviews, ViewedMark } from "$lib/state/repos.svelte";
  import {
    changeKindLabel,
    discardAllQuestion,
    discardQuestion,
    type ChangesScope,
    type DiffBase,
  } from "$lib/domain/changes";
  import { clickSelect, NO_SELECTION, pruneSelection, selectAll, type ListSelection } from "$lib/domain/listSelection";
  import { joinPath, splitPath } from "$lib/domain/paths";
  import type { MenuItem } from "$lib/domain/menu";

  interface Props {
    /** アプリのエディタで保存した回数（増えたら、定期的な取り直しを待たずに読み直す） */
    savedTick?: number;
    /** 見終わったファイルの印（worktree ごと） */
    reviews: Reviews;
    repoId: number;
    /** ファイルを読むディストリビューション（既定のものも名前で） */
    distro: string;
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
    /** 対象を確認して変更を破棄する（複数なら 1 回の確認でまとめて）。失敗したら理由の 1 行を返す */
    ondiscard: (changes: Change[], all: boolean) => Promise<string | null>;
    oncopy: (text: string, what: string) => void;
    /** エクスプローラーでファイルを選んだ状態にする */
    onreveal: (path: string) => void;
    onmenu: (e: MouseEvent | KeyboardEvent, items: MenuItem[]) => void;
    /** git の操作をしている（stash・pop を押せない） */
    busy: boolean;
    /** この worktree でしている・終わったばかりの git の操作の印（見出しに出す）。なければ null */
    op: { text: string; busy: boolean; failed: boolean } | null;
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
    /** 出している変更のレビューを AI に頼む（base は分岐点。HEAD との差なら null。files は変更の数） */
    onreview: (base: DiffBase | null, files: number) => void;
    /** コミットしていない変更のコミットを AI に頼む（files は変更の数） */
    oncommit: (files: number) => void;
    /** 比べるもの（bind: で渡す。モードを切り替えても残すため） */
    scope: ChangesScope;
    /** リポジトリの設定の filter を止めて調べている（中身が同じでも変更ありと出ることがある） */
    filtersOff: boolean;
  }
  let {
    savedTick = 0,
    reviews,
    repoId,
    distro,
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
    op,
    onstash,
    onpop,
    popTitle,
    agentCli,
    onagentcli,
    onask,
    onreview,
    oncommit,
    scope = $bindable(),
    filtersOff,
  }: Props = $props();

  /** stash・pop を動かし、終わったら一覧を取り直す（確認は出さない。どちらも元に戻せる） */
  async function runStash(op: () => Promise<boolean>) {
    await op();
    await load();
  }

  let changes = $state.raw<Change[] | null>(null);
  /** 一度に描く行の数（何十万件もの変更があるリポジトリを開いても、画面が固まらないように） */
  const PAGE = 1000;
  let shownCount = $state(PAGE);
  /** 選んでいるファイル（リポジトリのルートからのパス。Shift・Ctrl+クリックと Ctrl+A で複数選び、まとめて破棄する） */
  let selection = $state<ListSelection>(NO_SELECTION);
  const selected = $derived(new Set(selection.keys));
  /** 一覧に出している順のパス */
  const order = $derived((changes ?? []).map((c) => c.path));
  /**
   * HEAD との差（今の git の状態）。stash できるか・conflict があるかは、表示している比べるものによらずこれで決める
   * （分岐点との差では、分岐点まで戻した変更は出ず、conflict も M に見えるため）
   */
  let headChanges = $state.raw<Change[] | null>(null);
  /** HEAD との差を取りに行った回数。届いた応答がいちばん新しい取得のものでなければ捨てる（古い状態に戻さない） */
  let headSeq = 0;
  /** conflict しているファイル（リポジトリのルートからのパス） */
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
    const shown = target();
    // 一覧を取る前の印（取っている間に付け直した印を、古い一覧で外さないように）
    const markedBefore = reviews.viewedFiles(shown.repoId, shown.root);
    try {
      // HEAD との差は、届いた時点で反映する（stash・conflict の操作はこちらで決めるので、分岐点との差の
      // 応答待ちや失敗に巻き込まない）
      const seq = ++headSeq;
      const headP = gitChanges(gitDistro, at);
      const branchP = sc === "branch" ? gitBranchChanges(gitDistro, at) : null;
      void headP.then(
        (head) => {
          if (seq !== headSeq || !sameTarget(shown)) return;
          if (JSON.stringify(head) !== JSON.stringify(headChanges)) headChanges = head;
        },
        () => {},
      );
      let list: Change[];
      if (branchP === null) {
        list = await headP;
        if (!sameTarget(shown) || sc !== scope) return;
      } else {
        const got = await branchP;
        if (!sameTarget(shown) || sc !== scope) return;
        noBase = got === null;
        base = got && (base?.rev === got.merge_base ? base : { rev: got.merge_base, label: got.base });
        list = got?.changes ?? [];
      }
      // 変わっていなければ入れ替えない（一覧を描き直さない）
      const json = JSON.stringify(list);
      if (json !== lastJson || changes === null) {
        lastJson = json;
        changes = list;
        selection = pruneSelection(
          list.map((c) => c.path),
          selection,
        );
      }
      error = "";
      await refreshViewed(shown, list, markedBefore);
    } catch (e) {
      error = String(e);
    }
  });

  // worktree・リポジトリ・ディストリビューションか比べるものが変わったら読み直す（ほかに依存しないよう untrack する）
  $effect(() => {
    void root;
    void scope;
    void repoId;
    void gitDistro;
    untrack(() => {
      changes = null;
      shownCount = PAGE;
      selection = NO_SELECTION;
      headChanges = null;
      base = null;
      noBase = false;
      failure = "";
      void load();
    });
  });

  // アプリで保存したら、定期的な取り直しを待たずに読み直す
  let seenTick = untrack(() => savedTick);
  $effect(() => {
    const tick = savedTick;
    if (tick === seenTick) return;
    seenTick = tick;
    untrack(() => void load());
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

  /** 一覧を出している対象（リポジトリ・ディストリビューション・worktree）。時間のかかる問い合わせの前に取っておき、答えが届いたときに比べる */
  function target() {
    return { repoId, distro, root };
  }

  function sameTarget(t: ReturnType<typeof target>): boolean {
    return t.repoId === repoId && t.distro === distro && t.root === root;
  }

  /** ファイルが変わったかを見分ける値（なければ・読めなければ null） */
  function stampOf(t: ReturnType<typeof target>, path: string): Promise<string | null> {
    return fileStamp(t.distro, joinPath(t.root, path)).catch(() => null);
  }

  /** 見終わった印を付けたファイルのうち、印を付けた後に変わったもの・一覧から消えたものの印を外す */
  async function refreshViewed(t: ReturnType<typeof target>, list: Change[], marked: [string, ViewedMark][]) {
    if (marked.length === 0) return;
    const now = new Map(await Promise.all(marked.map(async ([p]) => [p, await stampOf(t, p)] as const)));
    if (!sameTarget(t)) return;
    reviews.refreshViewed(
      t.repoId,
      t.root,
      list.map((c) => c.path),
      now,
      marked,
    );
  }

  /** 見終わった印を付ける・外す（付けたときのファイルを見分ける値を覚え、変わったら外す） */
  async function toggleViewed(c: Change) {
    const t = target();
    if (reviews.isViewed(t.repoId, t.root, c.path)) {
      reviews.unmarkViewed(t.repoId, t.root, c.path);
      return;
    }
    const stamp = await stampOf(t, c.path);
    if (sameTarget(t)) reviews.markViewed(t.repoId, t.root, c.path, stamp);
  }

  /**
   * F7 / Shift+F7 で、変更の一覧の次・前のファイルの差分を開く（今開いている差分の次から。末尾から先頭へ戻る）。
   * ターミナルと入力欄の中では使わない（中のプログラムや入力に渡す）
   */
  function onWindowKey(e: KeyboardEvent) {
    if (e.key !== "F7" || e.ctrlKey || e.altKey || e.metaKey) return;
    const at = e.target instanceof Element ? e.target : null;
    // ダイアログを開いている間も使わない（後ろの差分を切り替えないように）
    if (at?.closest(".xterm, input, textarea, select, [contenteditable]") || document.querySelector("dialog[open]")) {
      return;
    }
    const openable = (changes ?? []).filter((c) => !c.display_only && !c.submodule);
    if (openable.length === 0) return;
    e.preventDefault();
    const i = openable.findIndex((c) => c.path === activePath);
    const n = openable.length;
    const next = i < 0 ? (e.shiftKey ? n - 1 : 0) : (i + (e.shiftKey ? -1 : 1) + n) % n;
    selection = { keys: [openable[next].path], anchor: openable[next].path };
    openDiff(openable[next], true);
  }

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
      c.staged ? tr("、git add 済み") : "",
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

  /** 見出しの ⋯ のメニュー: stash・pop・すべて破棄。開いている間に worktree や比べるものが変わったら動かさない */
  function moreMenu(): MenuItem[] {
    const opened = target();
    const openedScope = scope;
    const guarded = (action: () => void) => () => {
      if (sameTarget(opened) && scope === openedScope) action();
    };
    const all = changes ?? [];
    const pop = onpop;
    return [
      {
        label: "stash",
        hint: "git stash -u",
        disabled: busy || !onstash || !headChanges || headChanges.length === 0,
        action: guarded(() => onstash && void runStash(onstash)),
      },
      {
        label: "pop",
        hint: pop ? popTitle : tr("このブランチの stash はありません"),
        disabled: busy || !pop,
        action: guarded(() => pop && void runStash(pop)),
      },
      // 破棄は HEAD に戻す操作なので、HEAD との差を出しているときだけ
      ...(scope === "head"
        ? [
            "separator" as const,
            {
              label: tr("すべて破棄…"),
              danger: true,
              disabled: busy || all.length === 0 || discardAllQuestion(all) === null,
              action: guarded(() => void discard(changes ?? [], true)),
            },
          ]
        : []),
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
          if (root === openedRoot && gitDistro === openedDistro && scope === "head") void discard([c]);
        },
      },
    ];
  }

  /** 選んでいる複数のファイルのメニュー */
  function menuForSelected(list: Change[]): MenuItem[] {
    const openedRoot = root;
    const openedDistro = gitDistro;
    const discardable = list.filter((c) => discardQuestion(c) !== null).length;
    return [
      {
        label: tr("パスをコピー"),
        action: () => oncopy(list.map((c) => joinPath(root, c.path)).join("\n"), tr("パス")),
      },
      {
        label: tr("相対パスをコピー"),
        action: () => oncopy(list.map((c) => c.path).join("\n"), tr("相対パス")),
      },
      // 破棄は HEAD に戻す操作なので、ブランチの変更では出さない
      ...(scope === "branch"
        ? []
        : [
            "separator" as const,
            {
              label: tr("選んだ {0} 件の変更を破棄…", discardable),
              danger: true,
              disabled: busy || discardAllQuestion(list) === null,
              action: () => {
                if (root === openedRoot && gitDistro === openedDistro && scope === "head") void discard(list);
              },
            },
          ]),
    ];
  }

  /** 選んでいるファイル（一覧の順） */
  function selectedChanges(): Change[] {
    return (changes ?? []).filter((c) => selected.has(c.path));
  }

  /** all なら一覧のすべてを破棄する（「すべて破棄」。確認の文が変わる） */
  async function discard(list: Change[], all = false) {
    failure = "";
    failure = (await ondiscard(list, all)) ?? "";
    await load();
  }

  /** 一覧の上のキー: Ctrl+A ですべて選ぶ、Delete で選んだものを破棄する、Esc で選ぶのをやめる */
  function onListKey(e: KeyboardEvent) {
    if (e.key.toLowerCase() === "a" && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      selection = selectAll(order, selection);
    } else if (e.key === "Delete" && !e.ctrlKey && !e.altKey && !e.shiftKey && scope === "head" && !busy) {
      const list = selectedChanges();
      if (list.length === 0 || discardAllQuestion(list) === null) return;
      e.preventDefault();
      void discard(list);
    } else if (e.key === "Escape" && selection.keys.length > 1) {
      e.preventDefault();
      selection = NO_SELECTION;
    }
  }

  function onRowClick(e: MouseEvent, c: Change) {
    const mods = { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
    selection = clickSelect(order, selection, c.path, mods);
    // 足す・範囲で選ぶときは、差分を開かない
    if (!mods.shift && !mods.ctrl) openDiff(c, true);
  }

  function onRowMenu(e: MouseEvent | KeyboardEvent, c: Change) {
    if (selected.has(c.path) && selection.keys.length > 1) {
      onmenu(e, menuForSelected(selectedChanges()));
      return;
    }
    selection = { keys: [c.path], anchor: c.path };
    if (c.display_only) e.preventDefault();
    else onmenu(e, menuFor(c));
  }
</script>

<svelte:window onkeydown={onWindowKey} />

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
        Branch
      </button>
    </div>
    {#if op}
      <span class="hint busy" class:failed={op.failed} title={op.text}>
        {#if op.busy}<Spinner />{/if}
        {op.text}
      </span>
    {:else if scope === "branch" && base}
      <span class="hint" title={base.rev}>{tr("{0} との分岐点 {1} から", base.label, base.rev.slice(0, 7))}</span>
    {:else}
      <span class="hint"></span>
    {/if}
    <!-- コミットするのはコミットしていない変更なので、HEAD との差を出しているときだけ -->
    {#if scope === "head"}
      <button
        class="text"
        title={tr("新しいターミナルで AI を起動し、コミットしていない変更のコミットを頼む")}
        disabled={!changes || changes.length === 0}
        onclick={() => changes && oncommit(changes.length)}
      >
        {tr("コミット")}
      </button>
    {/if}
    <button
      class="text"
      title={tr("新しいターミナルで AI を起動し、出している変更のレビューを頼む")}
      disabled={!changes || changes.length === 0 || (scope === "branch" && !base)}
      onclick={() => changes && onreview(scope === "branch" ? base : null, changes.length)}
    >
      {tr("レビュー")}
    </button>
    <button
      class="icon"
      title={tr("stash・pop・すべて破棄")}
      aria-label={tr("stash・pop・すべて破棄")}
      aria-haspopup="menu"
      onclick={(e) => onmenu(e, moreMenu())}
    >
      ⋯
    </button>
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
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <ul onkeydown={onListKey}>
    {#if changes === null}
      <li class="none"><Spinner /> {tr("読み込み中…")}</li>
    {:else if changes.length === 0}
      <li class="none">{tr("変更はありません")}</li>
    {/if}
    {#each (changes ?? []).slice(0, shownCount) as c (c.path)}
      {@const [name, dir] = splitPath(c.path)}
      {@const viewed = reviews.isViewed(repoId, root, c.path)}
      <li>
        <div
          class="row"
          class:active={c.path === activePath}
          class:viewed
          class:selected={selected.has(c.path)}
          role="button"
          tabindex="0"
          class:inert={c.display_only || c.submodule}
          title={rowTitle(c)}
          onclick={(e) => onRowClick(e, c)}
          ondblclick={(e) => !e.shiftKey && !e.ctrlKey && !e.metaKey && openDiff(c, false)}
          onkeydown={(e) => e.key === "Enter" && openDiff(c, false)}
          oncontextmenu={(e) => onRowMenu(e, c)}
        >
          <FileIcon {name} />
          <span class="name" class:deleted={c.kind === "D"}>{name}</span>
          <span class="dir">{dir}</span>
          <span class="kind k{c.kind}" title={changeKindLabel(c.kind)}>{c.kind}</span>
          {#if !c.display_only}
            <button
              class="viewed-mark"
              aria-pressed={viewed}
              title={viewed ? tr("見終わった印を外す") : tr("見終わった印を付ける（ファイルが変わったら外れます）")}
              onclick={(e) => {
                e.stopPropagation();
                void toggleViewed(c);
              }}
              ondblclick={(e) => e.stopPropagation()}
            >
              {viewed ? "☑" : "☐"}
            </button>
          {/if}
        </div>
      </li>
    {/each}
    {#if changes && changes.length > shownCount}
      <li class="none">
        <button onclick={() => (shownCount += PAGE)}>
          {tr("続きを表示（残り {0} 件）", changes.length - shownCount)}
        </button>
      </li>
    {/if}
  </ul>
</div>

<style>
  .note {
    margin: 0 8px 4px 12px;
    font-size: 11px;
    color: var(--muted);
  }
  /* 見終わった印を付けたファイルは薄く出す */
  .row.viewed .name,
  .row.viewed .dir {
    opacity: 0.55;
  }
  .viewed-mark {
    flex: none;
    padding: 0 2px;
    border: none;
    background: transparent;
    color: var(--muted);
    font-size: 13px;
    line-height: 1;
  }
  .viewed-mark[aria-pressed="true"] {
    color: var(--accent);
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
  /* 動いている操作は、ボタンが押せない理由なので消えるほどには縮めない（入らなければ省き、全文はマウスを乗せて出す） */
  .hint.busy {
    flex: 0 1 auto;
    min-width: 6em;
    color: var(--accent);
  }
  .hint.busy.failed {
    color: var(--danger);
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
  .clis button + button {
    border-left: none;
  }
  .clis button:last-child {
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
    /* Shift・Ctrl+クリックで複数のファイルを選ぶので、文字を選ばない（パスは右クリックの「コピー」で取る） */
    user-select: none;
  }
  .row:hover {
    background: var(--sidebar-hover);
  }
  .row.active {
    background: var(--panel);
    box-shadow: inset 0 0 0 1px var(--border);
  }
  .row.selected {
    background: color-mix(in srgb, var(--accent) 16%, transparent);
  }
  /*
   * フォーカスの枠はブラウザの既定（白い太い枠）を使わない（Shift を押しながらのクリックはキー操作とみなされて枠が出る
   * ため）。キーで移ったときに分かるよう、選んでいない行は細い線で囲み、選んだ色の付いた行は左端に線を引く
   */
  .row:focus {
    outline: none;
  }
  .row:focus-visible:not(.selected) {
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  .row.selected:focus-visible {
    box-shadow: inset 3px 0 0 var(--accent);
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
