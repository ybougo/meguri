<script lang="ts">
  import { currentWorktree, type Repo, type Repos } from "./repos.svelte";
  import { relativeTime } from "./time";

  interface Props {
    repos: Repos;
    repo: Repo | null;
    /** 既定のディストリビューション名 */
    defaultDistro: string | null;
    now: number;
  }
  let { repos, repo, defaultDistro, now }: Props = $props();

  const wt = $derived(repo ? currentWorktree(repo) : null);
  const branch = $derived(wt?.branch ?? (wt?.head ? wt.head.slice(0, 7) : null));
</script>

<footer>
  {#if repo && wt}
    <button
      class="item branch"
      title={wt.branch ? "ブランチ名をコピー" : "コミットのハッシュをコピー（detached）"}
      onclick={() => branch && repos.copy(branch, wt.branch ? "ブランチ名" : "ハッシュ")}
    >
      ⎇ {branch}{wt.detached ? "（detached）" : ""}
    </button>
    {#if wt.upstream}
      <span class="item" title={`${wt.upstream.name} との差（↑ push していない / ↓ 取り込んでいない）`}>
        ↑{wt.upstream.ahead} ↓{wt.upstream.behind}
      </span>
    {:else if wt.branch}
      <span class="item muted">上流なし</span>
    {/if}
    {#if wt.dirty > 0}<span class="item" title="未コミットの変更（未追跡を含む）">変更 {wt.dirty}</span>{/if}
  {:else if repo}
    <span class="item muted">git の管理外</span>
  {/if}

  <span class="spacer"></span>

  {#if repos.notice}
    <span class="item notice" class:error={repos.notice.error} title={repos.notice.detail}>{repos.notice.text}</span>
  {/if}
  {#if repo?.busy}<span class="item">{repo.busy}中…</span>{/if}
  {#if repo?.fetching}
    <span class="item">fetch 中…</span>
  {:else if repo?.fetchedAt}
    <span class="item muted" title="最後に fetch した時刻">fetch: {relativeTime(repo.fetchedAt / 1000, now)}</span>
  {/if}
  {#if repo}
    <button class="item path" title="パスをコピー" onclick={() => repos.copy(repo.selected, "パス")}>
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
  }
  .item {
    flex: none;
    padding: 0 8px;
    line-height: 22px;
  }
  .branch,
  .path {
    border: none;
    border-radius: 0;
    background: transparent;
    color: inherit;
    font-size: 12px;
  }
  .branch {
    color: var(--text);
  }
  .branch:hover,
  .path:hover {
    background: var(--sidebar-hover);
    color: var(--text);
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
  .spacer {
    flex: 1;
  }
  .notice {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .notice {
    color: var(--text);
  }
  .notice.error {
    background: color-mix(in srgb, #e03131 14%, transparent);
    color: #c92a2a;
  }
</style>
