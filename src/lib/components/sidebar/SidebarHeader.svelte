<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import type { SidebarMode } from "$lib/domain/settings";
  import { relativeTime } from "$lib/domain/time";
  import { autoFetchBlockedText, type Repo } from "$lib/state/repos.svelte";

  interface Props {
    repo: Repo;
    mode: SidebarMode;
    /** git のリポジトリか（でなければ、フォルダとファイルのモードだけを出す） */
    isGit: boolean;
    /** 選んでいる worktree の未コミットの変更の数（変更のモードに数を添える） */
    dirty: number;
    /** チーフの依頼で、利用者を待っているものの数（Chief のモードに添える） */
    attention: number;
    /** 相対時刻の基準 */
    now: number;
    onmode: (mode: SidebarMode) => void;
    onfetch: () => void;
    /** 作るもの（branch・worktree）のメニューを開く */
    oncreate: (e: MouseEvent | KeyboardEvent) => void;
    onhide: () => void;
  }
  let { repo, mode, isGit, dirty, attention, now, onmode, onfetch, oncreate, onhide }: Props = $props();

  function fetchTitle(): string {
    if (repo.fetching) return tr("fetch 中…");
    const last = repo.fetchedAt
      ? tr("最後の fetch: {0}", relativeTime(repo.fetchedAt / 1000, now))
      : tr("まだ fetch していません");
    return repo.autoFetchBlocked ? `git fetch（${last}）\n${autoFetchBlockedText()}` : `git fetch（${last}）`;
  }
</script>

{#snippet tab(value: SidebarMode, on: boolean, label: string, title?: string, badge = 0)}
  <button class:on role="tab" aria-selected={on} {title} onclick={() => onmode(value)}>
    {label}{#if badge > 0}<span class="badge">{badge}</span>{/if}
  </button>
{/snippet}

<header>
  <div class="modes" role="tablist">
    {#if isGit}
      <!-- 単独の見出しなので、git の用語も先頭を大文字にする（文の中では小文字のまま） -->
      {@render tab("chief", mode === "chief", "Chief", tr("チーフに任せた作業"), attention)}
      {@render tab("branch", mode === "branch", "Branch")}
      {@render tab("worktree", mode === "worktree", "Worktree")}
      {@render tab("files", mode === "files", tr("ファイル"), tr("ファイル（Ctrl+Shift+E）"))}
      {@render tab("changes", mode === "changes", tr("変更"), tr("変更（Ctrl+Shift+G）"), dirty)}
    {:else}
      {@render tab("worktree", mode !== "files" && mode !== "search", tr("フォルダ"))}
      {@render tab("files", mode === "files", tr("ファイル"), tr("ファイル（Ctrl+Shift+E）"))}
    {/if}
    {@render tab("search", mode === "search", tr("検索"), tr("検索（Ctrl+Shift+F）"))}
  </div>
  <span class="spacer"></span>
  {#if isGit}
    <button class="icon" title={tr("branch・worktree を作る")} aria-haspopup="menu" onclick={oncreate}> + </button>
    <button class="icon" class:busy={repo.fetching} title={fetchTitle()} onclick={onfetch}>
      <span class="glyph" class:spin={repo.fetching}>↻</span>
    </button>
  {/if}
  <button class="icon" title={tr("左の一覧を隠す（Ctrl+Shift+B）")} onclick={onhide}>«</button>
</header>

<style>
  header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 8px 8px 6px 10px;
  }
  .spacer {
    flex: 1;
  }
  .modes {
    display: flex;
    flex-wrap: wrap;
    padding: 2px;
    border-radius: 8px;
    background: var(--sidebar-hover);
  }
  .modes button {
    padding: 1px 7px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
    font-size: 12px;
  }
  .modes button.on {
    background: var(--panel);
    color: var(--text);
    box-shadow: 0 1px 2px var(--shadow);
  }
  /* 変更の数のバッジ */
  .badge {
    display: inline-block;
    min-width: 16px;
    margin-left: 4px;
    padding: 0 4px;
    border-radius: 8px;
    background: var(--accent);
    color: var(--accent-text);
    font-size: 10px;
    font-weight: 700;
    line-height: 15px;
    text-align: center;
  }
  .icon {
    padding: 0 6px;
    border: none;
    background: transparent;
    color: var(--muted);
    font-size: 15px;
  }
  .icon:hover {
    color: var(--text);
  }
  /* fetch 中は色を変えて回す（OS で「アニメーションを減らす」にしていれば色だけ） */
  .busy {
    color: var(--accent);
  }
  .glyph {
    display: inline-block;
  }
  .glyph.spin {
    animation: spin 1s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .glyph.spin {
      animation: none;
    }
  }
</style>
