<script lang="ts">
  import "$lib/components/common/tabs.css";
  import { getLanguage, setLanguage, tr } from "$lib/i18n/i18n.svelte";
  import { getTheme, setTheme, THEMES, type Theme } from "$lib/state/theme.svelte";
  import { statusLabel } from "$lib/domain/agentStatus";
  import type { MenuItem } from "$lib/domain/menu";
  import { askText } from "$lib/state/confirm.svelte";
  import { baseName, gitMissingText, termsMark, type Repos } from "$lib/state/repos.svelte";
  import type { Workspaces } from "$lib/state/workspaces.svelte";
  import type { Preferences } from "$lib/state/preferences.svelte";
  import { closeRepo, closeWorkspace } from "$lib/state/closing";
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
  }
  let { workspaces, repos, prefs, defaultDistro, error, onopenfolder }: Props = $props();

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

  async function renameWorkspace() {
    const ws = workspaces.currentWorkspace;
    const name = await askText(
      tr("ワークスペースの名前（空にすると、開いているリポジトリの名前を出します）"),
      workspaces.displayName(ws),
      { ok: tr("保存") },
    );
    if (name !== null) workspaces.rename(ws.id, name);
  }

  const workspaceItems = $derived.by((): MenuItem[] => {
    const current = workspaces.currentWorkspace;
    return [
      ...workspaces.items.map((w): MenuItem => {
        const mark = workspaces.mark(w);
        const status = mark.status && mark.status.state !== "idle" ? statusLabel(mark.status) : undefined;
        return {
          label: `${w.id === current.id ? "● " : ""}${workspaces.displayName(w)}`,
          hint: w.id === current.id ? tr("表示中") : (status ?? (mark.unread ? tr("新しい出力") : undefined)),
          action: () => void workspaces.switchTo(w.id),
        };
      }),
      "separator",
      { label: tr("新しいワークスペース"), action: () => workspaces.create() },
      { label: tr("名前を変える…"), action: () => void renameWorkspace() },
      {
        label: tr("このワークスペースを閉じる…"),
        danger: true,
        disabled: workspaces.items.length < 2,
        action: () => void closeWorkspace(workspaces, current),
      },
    ];
  });

  const THEME_ICONS: Record<Theme, string> = { system: "◐", light: "☀", dark: "☾" };
  function themeLabel(t: Theme): string {
    return t === "system" ? tr("OS に合わせる") : t === "light" ? tr("ライト") : tr("ダーク");
  }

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
    <div class="theme" role="radiogroup" aria-label={tr("画面の明るさ")}>
      {#each THEMES as t (t)}
        <button
          role="radio"
          aria-checked={getTheme() === t}
          class:on={getTheme() === t}
          title={themeLabel(t)}
          disabled={!prefs.loaded}
          onclick={() => {
            setTheme(t);
            prefs.scheduleSave(true);
          }}
        >
          {THEME_ICONS[t]}
        </button>
      {/each}
    </div>
    <select
      class="language"
      aria-label={tr("表示言語")}
      title={tr("表示言語")}
      value={getLanguage()}
      disabled={!prefs.loaded}
      onchange={(e) => {
        setLanguage(e.currentTarget.value === "en" ? "en" : "ja");
        prefs.scheduleSave(true);
      }}
    >
      <option value="ja" lang="ja">日本語</option>
      <option value="en" lang="en">English</option>
    </select>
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
  /* ワークスペースの切り替え（右上。明るさの切り替えの左） */
  .workspace {
    display: flex;
    flex: 0 1 auto;
    align-items: center;
    align-self: center;
    gap: 5px;
    min-width: 0;
    max-width: 200px;
    /* 隣の明るさの切り替え（24px）と同じ高さにそろえる */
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
  .theme {
    display: flex;
    flex: none;
    align-self: center;
    gap: 1px;
    margin: 0 6px 3px 0;
    padding: 2px;
    border-radius: 7px;
    background: var(--sidebar-hover);
  }
  .theme button {
    width: 24px;
    height: 20px;
    padding: 0;
    border: none;
    border-radius: 7px;
    background: transparent;
    color: var(--muted);
    font-size: 12px;
    line-height: 20px;
  }
  .theme button:hover:not(:disabled) {
    background: transparent;
    color: var(--text);
  }
  .theme button.on {
    background: var(--panel);
    color: var(--accent);
    box-shadow: 0 1px 2px var(--shadow);
  }
  .language {
    flex: none;
    align-self: center;
    margin: 0 2px 3px 0;
    padding: 1px 4px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--panel);
    color: var(--text);
    font: 12px var(--font);
  }
</style>
