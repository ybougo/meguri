<script lang="ts">
  import "$lib/components/common/tabs.css";
  import { getLanguage, setLanguage, tr } from "$lib/i18n/i18n.svelte";
  import { getTheme, setTheme, THEMES, type Theme } from "$lib/state/theme.svelte";
  import { baseName, gitMissingText, termsMark, type Repos } from "$lib/state/repos.svelte";
  import type { Preferences } from "$lib/state/preferences.svelte";
  import { closeRepo } from "$lib/state/closing";
  import { drag } from "$lib/state/drag.svelte";
  import StatusMark from "$lib/components/common/StatusMark.svelte";

  interface Props {
    repos: Repos;
    prefs: Preferences;
    /** 既定のディストリビューション名（distro が null のリポジトリの見出しに出す） */
    defaultDistro: string | null;
    /** 上段に出すエラー（WSL に届かない・設定を読めないなど） */
    error: string;
    onopenfolder: () => void;
  }
  let { repos, prefs, defaultDistro, error, onopenfolder }: Props = $props();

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
  {#if error}<span class="error" title={error}>{error}</span>{/if}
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
</nav>

<style>
  .repo-tabs {
    background: var(--panel-2);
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
    align-self: center;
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
    margin: 0 6px 3px auto;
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
