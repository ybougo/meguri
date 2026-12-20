<script lang="ts">
  import "$lib/components/common/tabs.css";
  import { tr } from "$lib/i18n/i18n.svelte";
  import { baseName, gitMissingText, termsMark, type Repos } from "$lib/state/repos.svelte";
  import type { Workspaces } from "$lib/state/workspaces.svelte";
  import type { Preferences } from "$lib/state/preferences.svelte";
  import { closeRepo } from "$lib/state/closing";
  import { workspaceMenuItems } from "$lib/state/workspaceMenu";
  import { drag } from "$lib/state/drag.svelte";
  import StatusMark from "$lib/components/common/StatusMark.svelte";
  import ContextMenu from "$lib/components/common/ContextMenu.svelte";

  interface Props {
    workspaces: Workspaces;
    /** 今のワークスペースのリポジトリ */
    repos: Repos;
    prefs: Preferences;
    /** 既定のディストリビューション名（distro が null のリポジトリの見出しに出す） */
    defaultDistro: string | null;
    /** 上段に出すエラー（WSL に届かない・設定を読めないなど） */
    error: string;
    onopenfolder: () => void;
    /** 設定の画面を開く */
    onsettings: () => void;
  }
  let { workspaces, repos, prefs, defaultDistro, error, onopenfolder, onsettings }: Props = $props();

  /** ワークスペースの切り替えのメニュー（開いていなければ null） */
  let workspaceMenu = $state<{ x: number; y: number; anchor: HTMLElement } | null>(null);

  /** 裏のワークスペースのターミナルの印（いちばん急ぎのもの。切り替えのボタンに出す） */
  const backgroundMark = $derived(
    termsMark(
      workspaces.opened
        .filter((w) => w.id !== workspaces.currentId)
        .flatMap((w) => w.repos.list.flatMap((r) => r.groups.flatMap((g) => g.terms))),
    ),
  );

  function toggleWorkspaceMenu(anchor: HTMLElement) {
    const rect = anchor.getBoundingClientRect();
    workspaceMenu = workspaceMenu ? null : { x: rect.left, y: rect.bottom + 4, anchor };
  }

  const workspaceItems = $derived(workspaceMenuItems(workspaces));

  /** 中クリックで閉じる */
  function onAuxClick(e: MouseEvent, close: () => void) {
    if (e.button === 1) {
      e.preventDefault();
      close();
    }
  }

  let tabsEl = $state<HTMLElement>();
  /** 上段のタブから始めたドラッグがタブの列の上にあれば、並べ替えで入る位置（タブの真ん中より左ならその前） */
  drag.reorderAt = (x, y, source) => {
    if (source.kind !== "worktree" || !source.tab || !tabsEl) return null;
    const bar = tabsEl.getBoundingClientRect();
    if (x < bar.left || x >= bar.right || y < bar.top || y >= bar.bottom) return null;
    const tabs = [...tabsEl.querySelectorAll<HTMLElement>(":scope > .tab")].map((el) => el.getBoundingClientRect());
    if (tabs.length === 0) return null;
    let index = tabs.findIndex((r) => x < r.left + r.width / 2);
    if (index < 0) index = tabs.length;
    const edge = index < tabs.length ? tabs[index].left - 2 : tabs[tabs.length - 1].right + 1;
    const ref = tabs[Math.min(index, tabs.length - 1)];
    return { index, rect: { x: edge - 1, y: ref.top, w: 2, h: ref.height } };
  };
  drag.onreorder = (index, source) => {
    if (source.kind === "worktree") repos.moveRepo(source.repoId, index);
  };
</script>

<!-- タブの列だけを横にスクロールし、右の操作（ワークスペース・明るさ・言語）はタブが多くても常に見えるよう外に置く -->
<header class="repo-bar">
  <nav class="tabs repo-tabs" bind:this={tabsEl}>
    {#each repos.list as r (r.id)}
      {@const mark = termsMark(r.groups.flatMap((g) => g.terms))}
      {@const warning = r.error || r.fetchError || gitMissingText(r, r.distro ?? defaultDistro ?? "")}
      <div
        class="tab"
        class:active={r.id === repos.activeId}
        class:shown={r.id !== repos.activeId && repos.panes.some((p) => p.repoId === r.id)}
        title={tr("{0}:{1}（ドラッグでタブを並べ替える・区画に出す）", r.distro ?? defaultDistro ?? "", r.path)}
        role="tab"
        tabindex="-1"
        aria-selected={r.id === repos.activeId}
        onclick={() => repos.select(r.id)}
        onkeydown={() => {}}
        onpointerdown={(e) =>
          drag.start(e, { kind: "worktree", repoId: r.id, path: r.selected, tab: true }, baseName(r.path))}
        onauxclick={(e) => onAuxClick(e, () => void closeRepo(repos, r))}
      >
        <StatusMark status={mark.status} unread={mark.unread} />
        <span class="label">{baseName(r.path)}</span>
        {#if warning}<span class="warn" title={warning}>⚠</span>{/if}
        <button
          class="close"
          title={tr("閉じる")}
          onclick={(e) => {
            e.stopPropagation();
            void closeRepo(repos, r);
          }}
        >
          ×
        </button>
      </div>
    {/each}
    <button class="add" title={tr("フォルダを開く（Ctrl+Shift+O）")} onclick={onopenfolder}>+</button>
  </nav>
  <div class="controls">
    {#if error}<span class="error" title={error}>{error}</span>{/if}
    <button
      class="workspace"
      class:open={workspaceMenu !== null}
      aria-haspopup="menu"
      aria-expanded={workspaceMenu !== null}
      disabled={!prefs.loaded}
      title={tr("ワークスペース（開いているリポジトリと区画の並びの組）を切り替える")}
      onclick={(e) => toggleWorkspaceMenu(e.currentTarget)}
    >
      <StatusMark status={backgroundMark.status} unread={backgroundMark.unread} />
      <span class="label">{workspaces.displayName(workspaces.currentWorkspace)}</span>
      <span class="caret">▾</span>
    </button>
    <button class="settings" title={tr("設定")} aria-label={tr("設定")} disabled={!prefs.loaded} onclick={onsettings}>
      <!-- 歯車（文字の ⚙ はフォントによって小さく・ずれて出るので SVG で描く） -->
      <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
        <path
          fill="currentColor"
          fill-rule="evenodd"
          d="M10.3 2h3.4l.5 2.6a7.6 7.6 0 0 1 1.9 1.1l2.5-.9 1.7 2.9-2 1.7a7.7 7.7 0 0 1 0 2.2l2 1.7-1.7 2.9-2.5-.9a7.6 7.6 0 0 1-1.9 1.1l-.5 2.6h-3.4l-.5-2.6a7.6 7.6 0 0 1-1.9-1.1l-2.5.9-1.7-2.9 2-1.7a7.7 7.7 0 0 1 0-2.2l-2-1.7 1.7-2.9 2.5.9a7.6 7.6 0 0 1 1.9-1.1ZM12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8Z"
        />
      </svg>
    </button>
  </div>
</header>
{#if workspaceMenu}
  <ContextMenu
    x={workspaceMenu.x}
    y={workspaceMenu.y}
    anchor={workspaceMenu.anchor}
    items={workspaceItems}
    onclose={() => (workspaceMenu = null)}
  />
{/if}

<style>
  .repo-bar {
    display: flex;
    min-width: 0;
    background: var(--panel-2);
    box-shadow: inset 0 -1px 0 var(--border);
  }
  .repo-tabs {
    flex: 1 1 auto;
  }
  /* 右の操作。タブの列（.tabs）と同じく上を空け、下の境界線の上にそろえる */
  .controls {
    display: flex;
    flex: none;
    align-items: center;
    max-width: 50%;
    padding: 4px 6px 0 0;
  }
  /* ワークスペースの切り替え（右上。設定のボタンの左） */
  .workspace {
    display: flex;
    flex: 0 1 auto;
    align-items: center;
    align-self: center;
    gap: 5px;
    min-width: 0;
    max-width: 200px;
    /* 隣の設定のボタン（24px）と同じ高さにそろえる */
    box-sizing: border-box;
    height: 24px;
    margin: 0 6px 3px 0;
    padding: 0 8px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--panel);
    color: var(--text);
    font-size: 12px;
  }
  .workspace.open {
    border-color: var(--accent);
  }
  /* 日本語のフォント（Yu Gothic UI）は枠の中で上寄りに描かれるので、1px 下げて真ん中に見えるようにする */
  .workspace .label {
    padding-top: 1px;
    overflow: hidden;
    line-height: 1;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .caret {
    flex: none;
    color: var(--muted);
    font-size: 10px;
  }
  /* フォーカスしていない区画に出しているリポジトリ */
  .tab.shown {
    color: var(--text);
  }
  .warn {
    flex: none;
    color: var(--warn);
    font-size: 12px;
  }
  .error {
    flex: 0 1 auto;
    min-width: 0;
    margin: 0 8px 3px 0;
    overflow: hidden;
    color: var(--danger);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* 明るさの切り替え（言語の選択の左） */
  /* 設定（右上の端。ワークスペースの切り替えと同じ高さ） */
  .settings {
    display: grid;
    flex: none;
    align-self: center;
    place-items: center;
    box-sizing: border-box;
    width: 26px;
    height: 24px;
    margin: 0 0 3px;
    padding: 0;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
  }
  .settings:hover:not(:disabled) {
    border-color: var(--border);
    background: var(--panel);
    color: var(--text);
  }
</style>
