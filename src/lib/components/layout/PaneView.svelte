<script lang="ts">
  import "$lib/components/common/tabs.css";
  import { tr } from "$lib/i18n/i18n.svelte";
  import {
    baseName,
    termLabel,
    worktreeLabel,
    worktreeName,
    type DocTab,
    type Pane,
    type Repos,
  } from "$lib/state/repos.svelte";
  import { closeDoc, closePane, closeTerminal } from "$lib/state/closing";
  import type { PaneGeometry } from "$lib/state/paneGeometry.svelte";
  import type { PaneTab } from "$lib/state/tabMenu";
  import { drag } from "$lib/state/drag.svelte";
  import FileIcon from "$lib/components/common/FileIcon.svelte";
  import StatusMark from "$lib/components/common/StatusMark.svelte";

  interface Props {
    repos: Repos;
    geometry: PaneGeometry;
    paneId: number;
    /** 既定のディストリビューション名（distro が null のリポジトリの見出しに出す） */
    defaultDistro: string | null;
    /** この区画の起動メニューを開いている */
    presetsOpen: boolean;
    /** 起動メニュー（ターミナルの +）を開く・閉じる */
    onpresets: (anchor: HTMLElement, pane: Pane) => void;
    /** タブの右クリック */
    ontabmenu: (e: MouseEvent, pane: Pane, tab: PaneTab) => void;
    /** 見出しの何もない所の右クリック（区画のメニュー） */
    onpanemenu: (e: MouseEvent, pane: Pane) => void;
    /** ファイルを指定して開く（Ctrl+P） */
    onquickopen: () => void;
  }
  let { repos, geometry, paneId, defaultDistro, presetsOpen, onpresets, ontabmenu, onpanemenu, onquickopen }: Props =
    $props();

  /**
   * 見出しの何もない所（タブ・ボタンの外）か。ここをつかむと区画ごと動かし、ダブルクリックで最大化し、右クリックで区画の
   * メニューを出す（ターミナルのタブのドラッグと取り違えないように、タブの上では使わない）
   */
  function blankHead(e: Event): boolean {
    const t = e.target;
    return t instanceof Element && (t === e.currentTarget || t.matches(".tabs, .pane-label, .pane-tools"));
  }

  const p = $derived(repos.pane(paneId));
  const terms = $derived(p ? repos.termsIn(p) : []);
  const multi = $derived(repos.panes.length > 1);

  /** 中クリックで閉じる */
  function onAuxClick(e: MouseEvent, close: () => void) {
    if (e.button === 1) {
      e.preventDefault();
      close();
    }
  }

  /** 区画の見出し（区画が 2 つ以上のとき） */
  function paneLabel(p: Pane): string {
    const repo = repos.find(p.repoId);
    if (!repo) return baseName(p.path);
    const w = repo.status?.kind === "repo" ? repo.status.worktrees.find((w) => w.path === p.path) : undefined;
    const label =
      repo.path === p.path && !w ? baseName(repo.path) : `${baseName(repo.path)} › ${worktreeLabel(repo, p.path)}`;
    const note = repos.noteOf(repo, p.path);
    return note ? `${label} · ${note}` : label;
  }

  function docLabel(d: DocTab): string {
    return d.kind === "request" ? d.title : baseName(d.path);
  }

  /** 差分のタブに添える worktree の名前（worktree が 1 つだけなら出さない） */
  function diffWorktree(d: DocTab): string | null {
    const repo = d.kind === "diff" ? repos.find(d.repoId) : undefined;
    if (d.kind !== "diff" || repo?.status?.kind !== "repo") return null;
    return repo.status.worktrees.filter((w) => !w.bare).length > 1 ? worktreeName(repo, d.worktree) : null;
  }

  function paneTitle(p: Pane): string {
    const repo = repos.find(p.repoId);
    const note = repo ? repos.noteOf(repo, p.path) : "";
    return `${repo?.distro ?? defaultDistro ?? ""}:${p.path}${note ? `\n${tr("メモ: {0}", note)}` : ""}`;
  }
</script>

{#if p}
  <div
    class="pane"
    class:focused={multi && p.id === repos.focusedPaneId}
    role="group"
    aria-label={paneLabel(p)}
    use:geometry.trackPane={p.id}
    onpointerdown={() => repos.focusPane(p.id)}
  >
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="pane-head"
      title={repos.maximized === p.id
        ? tr("何もない所: ドラッグで区画を動かす・ダブルクリックで元の並びに戻す（Ctrl+Shift+Z）")
        : tr(
            "何もない所: ドラッグで区画を動かす（端なら隣へ、真ん中なら入れ替え）・ダブルクリックで最大化（Ctrl+Shift+Z）",
          )}
      onpointerdown={(e) => {
        if (blankHead(e)) drag.start(e, { kind: "pane", paneId: p.id }, tr("区画: {0}", paneLabel(p)));
      }}
      ondblclick={(e) => blankHead(e) && repos.toggleMaximize(p.id)}
      oncontextmenu={(e) => {
        if (blankHead(e)) onpanemenu(e, p);
      }}
    >
      <nav class="tabs term-tabs">
        {#each terms as t (t.id)}
          <div
            class="tab"
            class:active={p.activeDocId == null && t.id === p.activeTermId}
            class:exited={t.exited}
            title={tr("{0}（ドラッグで区画を分割・移動）", termLabel(t))}
            role="tab"
            tabindex="-1"
            aria-selected={p.activeDocId == null && t.id === p.activeTermId}
            onclick={() => repos.selectTerminal(t.id)}
            onkeydown={() => {}}
            onpointerdown={(e) => drag.start(e, { kind: "term", termId: t.id }, termLabel(t))}
            onauxclick={(e) => onAuxClick(e, () => void closeTerminal(repos, t))}
            oncontextmenu={(e) => ontabmenu(e, p, { term: t })}
          >
            <StatusMark status={t.status} unread={t.unread} />
            <span class="label">{termLabel(t)}</span>
            <button
              class="close"
              title={tr("閉じる（Ctrl+Shift+W）")}
              onclick={(e) => {
                e.stopPropagation();
                void closeTerminal(repos, t);
              }}
            >
              ×
            </button>
          </div>
        {/each}
        {#each p.docs as d (d.id)}
          <div
            class="tab doc"
            class:active={d.id === p.activeDocId}
            class:preview={d.preview}
            title={`${d.kind === "request" ? d.title : d.kind === "diff" ? `${tr("{0} の差分（HEAD ↔ 作業中）", d.path)}\n${d.worktree}\n` : d.path}${d.preview ? tr("（仮のタブ。ダブルクリックで確定）") : ""}${tr("（ドラッグで区画を分割・移動）")}`}
            role="tab"
            tabindex="-1"
            aria-selected={d.id === p.activeDocId}
            onclick={() => repos.selectDoc(d.id)}
            ondblclick={() => repos.pinDoc(d.id)}
            onkeydown={() => {}}
            onpointerdown={(e) => drag.start(e, { kind: "doc", docId: d.id }, docLabel(d))}
            onauxclick={(e) => onAuxClick(e, () => void closeDoc(repos, d))}
            oncontextmenu={(e) => ontabmenu(e, p, { doc: d })}
          >
            {#if d.kind === "request"}<span class="doc-icon">≡</span>{:else}<FileIcon name={d.path} />{/if}
            <span class="label">{docLabel(d)}</span>
            {#if diffWorktree(d)}<span class="doc-worktree">{diffWorktree(d)}</span>{/if}
            {#if d.kind === "diff"}<span class="doc-icon" title={tr("差分")}>±</span>{/if}
            {#if d.dirty}<span class="doc-dirty" title={tr("保存していない変更があります")}>●</span>{/if}
            <button
              class="close"
              title={tr("閉じる（Ctrl+Shift+W）")}
              onclick={(e) => {
                e.stopPropagation();
                void closeDoc(repos, d);
              }}
            >
              ×
            </button>
          </div>
        {/each}
        <button
          class="add terminal-launch"
          title={tr("起動プリセット")}
          aria-label={tr("起動プリセット")}
          aria-haspopup="menu"
          aria-expanded={presetsOpen}
          onclick={(e) => onpresets(e.currentTarget, p)}
        >
          +
        </button>
      </nav>
      {#if multi}<span class="pane-label" title={paneTitle(p)}>{paneLabel(p)}</span>{/if}
      <div class="pane-tools">
        <button title={tr("ファイルを開く（Ctrl+P）")} onclick={onquickopen}>🔍</button>
        <button
          title={tr("右に分割（Ctrl+Shift+D）。Alt を押しながらで下に分割")}
          onclick={(e) => repos.splitPane(p.id, e.altKey ? "bottom" : "right")}
        >
          ◫
        </button>
        {#if multi}
          <button
            title={tr("区画を閉じる（中のターミナルは裏で動き続けます）")}
            onclick={() => void closePane(repos, p)}
          >
            ×
          </button>
        {/if}
      </div>
    </div>
    <div class="pane-body" use:geometry.trackBody={p.id}>
      {#if terms.length === 0 && p.activeDocId == null}
        <div class="empty"><button onclick={() => repos.addTerminal(p.id)}>{tr("ターミナルを開く")}</button></div>
      {/if}
    </div>
  </div>
{/if}

<style>
  /* 区画は角の丸いカード。ターミナルは別の層（PaneSlot）に重ねるので、そちらも同じ丸みで切る */
  .pane {
    display: grid;
    flex: 1;
    grid-template-rows: auto 1fr;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--panel);
  }
  .pane-head {
    display: flex;
    min-width: 0;
    background: var(--panel);
    box-shadow: inset 0 -1px 0 var(--border);
  }
  /* タブの幅を先に取る（右の場所の表示は残りの幅で縮む） */
  .pane-head .tabs {
    flex: 1 1 auto;
    min-width: 0;
    box-shadow: none;
  }
  /* フォーカスしている区画（区画が 2 つ以上のとき）は、カードの縁を水色にする */
  .pane.focused {
    border-color: color-mix(in srgb, var(--accent) 70%, var(--border));
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 25%, transparent);
  }
  /* 区画の場所（区画が 2 つ以上のとき）。右端に控えめに出し、狭いときはタブより先に縮める */
  .pane-label {
    flex: 0 1000 auto;
    align-self: center;
    min-width: 0;
    max-width: 40%;
    padding-left: 8px;
    overflow: hidden;
    color: var(--muted);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pane.focused .pane-label {
    color: var(--text);
  }
  .pane-tools {
    display: flex;
    flex: none;
    align-items: center;
    gap: 2px;
    padding: 0 6px;
  }
  .pane-tools button {
    padding: 0 6px;
    border: none;
    background: transparent;
    color: var(--muted);
    font-size: 15px;
    line-height: 1.4;
  }
  .pane-tools button:hover {
    background: var(--panel-2);
    color: var(--text);
  }
  .pane-body {
    position: relative;
    min-height: 0;
    background: var(--term-bg);
  }
  .empty {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    background: var(--bg);
  }
  .term-tabs {
    background: var(--panel);
  }
  /* 区画の選んでいるタブは、下のターミナルと同じ地にしてつなげる（見出しと本体の間に段を作らない） */
  .term-tabs .tab.active {
    border-color: var(--term-bg);
    background: var(--term-bg);
    color: var(--ink-text);
  }
  .term-tabs .tab.active .doc-icon,
  .term-tabs .tab.active .close {
    color: var(--ink-muted);
  }
  .term-tabs .tab.active .close:hover {
    background: var(--ink-hover);
    color: var(--ink-text);
  }
  .doc-icon {
    flex: none;
    color: var(--muted);
    font-family: var(--mono);
  }
  .doc-worktree {
    max-width: 12em;
    overflow: hidden;
    color: var(--muted);
    font-size: 11px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* 仮のタブは斜体にする */
  .tab.preview .label {
    font-style: italic;
  }
  .doc-dirty {
    flex: none;
    color: var(--warn);
    font-size: 11px;
  }
  .tab.exited .label {
    text-decoration: line-through;
    opacity: 0.6;
  }
  .terminal-launch {
    flex: none;
    min-width: 28px;
    min-height: 24px;
  }
  .terminal-launch:hover,
  .terminal-launch[aria-expanded="true"] {
    background: var(--panel-2);
    color: var(--text);
  }
</style>
