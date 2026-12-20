<script lang="ts">
  import Spinner from "$lib/components/common/Spinner.svelte";
  import { tr } from "$lib/i18n/i18n.svelte";
  import {
    autoFetchBlockedText,
    currentWorktree,
    gitMissingText,
    shortRef,
    type Repo,
    type Repos,
  } from "$lib/state/repos.svelte";
  import { relativeTime } from "$lib/domain/time";

  interface Props {
    repos: Repos;
    repo: Repo | null;
    defaultDistro: string | null;
    now: number;
    blockedCount: number;
    blockedMenuOpen: boolean;
    onblocked: (anchor: HTMLElement) => void;
  }
  let { repos, repo, defaultDistro, now, blockedCount, blockedMenuOpen, onblocked }: Props = $props();

  const wt = $derived(repo ? currentWorktree(repo) : null);
  const branch = $derived(shortRef(wt));
</script>

<footer>
  {#if repo && wt}
    <button
      class="item branch"
      title={`${branch}\n${wt.branch ? tr("ブランチ名をコピー") : tr("コミットのハッシュをコピー（detached）")}`}
      onclick={() => branch && repos.copy(branch, wt.branch ? tr("ブランチ名") : tr("ハッシュ"))}
    >
      ⎇ {branch}{wt.detached ? tr("（detached）") : ""}
    </button>
    {#if wt.upstream}
      <span class="item" title={tr("{0} との差（↑ push していない / ↓ 取り込んでいない）", wt.upstream.name)}>
        ↑{wt.upstream.ahead} ↓{wt.upstream.behind}
      </span>
    {:else if wt.branch}
      <span class="item muted">{tr("上流なし")}</span>
    {/if}
    {#if wt.dirty > 0}<span class="item" title={tr("未コミットの変更（untracked を含む）")}>
        {tr("変更")}
        {wt.dirty}
      </span>{/if}
  {:else if repo?.status?.kind === "git_missing"}
    <span class="item warn">{gitMissingText(repo, repo.distro ?? defaultDistro ?? "")}</span>
  {:else if repo?.enclosingRepo}
    <span class="item muted">{tr("git のリポジトリ {0} の中", repo.enclosingRepo)}</span>
  {:else if repo}
    <span class="item muted">{tr("git の管理外")}</span>
  {/if}
  {#if blockedCount > 0}
    <button
      class="item blocked"
      title={tr("対応待ちのターミナル（Ctrl+Shift+M で次へ）")}
      aria-haspopup="menu"
      aria-expanded={blockedMenuOpen}
      onclick={(e) => onblocked(e.currentTarget)}
    >
      {tr("対応待ち")}
      {blockedCount}
    </button>
  {/if}

  <span class="spacer"></span>

  <!-- 操作の結果の知らせと、動いている操作は地の色を変えて目立たせる（動かす印は使わない） -->
  {#if repos.notice}
    <span class="item notice" class:error={repos.notice.error} title={repos.notice.detail}>
      {repos.notice.error ? "" : "✓ "}{repos.notice.text}
    </span>
  {/if}
  {#if repo?.busy}<span class="item busy"><Spinner /> {tr("{0}中…", repo.busy)}</span>{/if}
  {#if repo?.fetching}
    <span class="item busy"><Spinner /> {tr("fetch 中…")}</span>
  {:else if repo?.autoFetchBlocked}
    <span class="item muted" title={autoFetchBlockedText()}>{tr("自動 fetch なし")}</span>
  {:else if repo?.fetchedAt}
    <span class="item muted" title={tr("最後に fetch した時刻")}>
      fetch: {relativeTime(repo.fetchedAt / 1000, now)}
    </span>
  {/if}
  {#if repo}
    <button class="item path" title={tr("パスをコピー")} onclick={() => repos.copy(repo.selected, tr("パス"))}>
      {repo.selected}
    </button>
    <span class="item muted">{repo.distro ?? defaultDistro ?? "WSL"}</span>
  {/if}
</footer>

<style>
  footer {
    display: flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
    height: 24px;
    padding: 0 6px;
    border-top: 1px solid var(--border);
    background: var(--panel-2);
    color: var(--muted);
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
  }
  .item {
    flex: none;
    padding: 0 8px;
    line-height: 22px;
  }
  .branch,
  .path,
  .blocked {
    border: none;
    border-radius: 0;
    background: transparent;
    color: inherit;
    font-size: 12px;
  }
  .branch,
  .blocked {
    color: var(--text);
  }
  .branch:hover,
  .path:hover,
  .blocked:hover,
  .blocked[aria-expanded="true"] {
    background: var(--sidebar-hover);
    color: var(--text);
  }
  .blocked::before {
    display: inline-block;
    width: 7px;
    height: 7px;
    margin-right: 5px;
    border-radius: 50%;
    background: var(--warn);
    content: "";
  }
  /* 長いブランチ名は縮めて省く（縮めないと、右の場所やディストリビューションが画面の外に押し出される）。
     ただし先頭が読める幅は残す */
  .branch {
    flex: 0 1 auto;
    min-width: min(8em, 30%);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .path {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    font-family: var(--mono);
    opacity: 0.9;
    text-overflow: ellipsis;
  }
  .muted {
    opacity: 0.85;
  }
  /* WSL に git がない（左の一覧に入れ方を出す） */
  .warn {
    color: var(--warn);
  }
  .spacer {
    flex: 1;
  }
  .notice {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .notice,
  .busy {
    background: color-mix(in srgb, var(--accent) 14%, transparent);
    color: var(--text);
  }
  .notice.error {
    background: color-mix(in srgb, var(--danger) 14%, transparent);
    color: var(--danger);
  }
</style>
