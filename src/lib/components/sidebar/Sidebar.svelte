<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import { tick } from "svelte";
  import { menuPosition, type MenuItem, type MenuState } from "$lib/domain/menu";
  import { relativeTime } from "$lib/domain/time";
  import type { SidebarMode } from "$lib/domain/settings";
  import type { AgentCli } from "$lib/domain/agent";
  import type { ChangesScope } from "$lib/domain/changes";
  import { stash, stashesOf, type BranchMenuContext } from "$lib/state/branchMenu";
  import { askReview } from "$lib/state/agentRequests";
  import {
    baseName,
    currentWorktree,
    gitMissingText,
    opMark,
    worktreeLabel,
    type Repo,
    type Repos,
  } from "$lib/state/repos.svelte";
  import ContextMenu from "$lib/components/common/ContextMenu.svelte";
  import FileTree from "$lib/components/sidebar/FileTree.svelte";
  import ChangesList from "$lib/components/sidebar/ChangesList.svelte";
  import ReviewDrafts from "$lib/components/sidebar/ReviewDrafts.svelte";
  import SearchPanel, { newSearchView, type SearchTarget } from "$lib/components/sidebar/SearchPanel.svelte";
  import { replaceSearch } from "$lib/app/replace";
  import BranchList, { newBranchListView } from "$lib/components/sidebar/BranchList.svelte";
  import WorktreeList from "$lib/components/sidebar/WorktreeList.svelte";
  import GitMissing from "$lib/components/sidebar/GitMissing.svelte";
  import WorktreeCreate from "$lib/components/sidebar/WorktreeCreate.svelte";
  import SidebarHeader from "$lib/components/sidebar/SidebarHeader.svelte";

  interface Props {
    repos: Repos;
    repo: Repo;
    mode: SidebarMode;
    onmode: (mode: SidebarMode) => void;
    onhide: () => void;
    /** 相対時刻の基準（定期的に更新する） */
    now: number;
    /** エージェントに頼むときに起動する CLI（最後に選んだもの） */
    agentCli: AgentCli;
    onagentcli: (cli: AgentCli) => void;
    /** 検索の入力欄にフォーカスを移す（Ctrl+Shift+F のたびに増える） */
    searchFocus: number;
    /** 開いているどれかのワークスペースで、保存していない変更のあるファイルか（全文検索の置換で飛ばす） */
    unsavedFile: (distro: string, path: string) => Promise<boolean>;
    /** worktree で動いているターミナルの数（裏のワークスペースのものも含める） */
    countRunning: (repo: Repo, path: string) => number;
  }
  let { repos, repo, mode, onmode, onhide, now, agentCli, onagentcli, searchFocus, unsavedFile, countRunning }: Props =
    $props();

  let menu = $state<MenuState | null>(null);
  /** worktree を作るダイアログ（最初に入れておく branch 名）。閉じていれば null */
  let creating = $state<{ repo: Repo; branch: string; remote: string | null } | null>(null);
  /** branch モードの絞り込みと欄の開閉。モードやリポジトリを切り替えても残す */
  let branchView = $state(newBranchListView());
  /** 変更の一覧で比べるもの（HEAD・ブランチ）。モードやリポジトリを切り替えても残す */
  let changesScope = $state<ChangesScope>("head");
  /** 全文検索の文字・条件と結果。モードやリポジトリを切り替えても残す */
  let searchView = $state(newSearchView());

  /** 全文検索で探す場所（すべてのリポジトリなら上段のタブの順に、それぞれ選んでいる worktree） */
  const searchTargets = $derived.by((): SearchTarget[] => {
    const target = (r: Repo): SearchTarget => ({
      repoId: r.id,
      label: r.selected === r.path ? baseName(r.path) : `${baseName(r.path)} › ${worktreeLabel(r, r.selected)}`,
      gitDistro: r.distro,
      root: r.selected,
    });
    return searchView.allRepos && repos.list.length > 1 ? repos.list.map(target) : [target(repo)];
  });

  const isGit = $derived(repo.status?.kind === "repo");
  /** WSL に git がないときの知らせ */
  const gitMissing = $derived(gitMissingText(repo, repos.distroName(repo.id)));
  const current = $derived(currentWorktree(repo));
  /** 選んでいる worktree が消えた（ファイルの一覧も変更も取れないので、代わりに案内を出す） */
  const gone = $derived(repos.vanished(repo, repo.selected));
  /** フォーカスしている区画で出しているファイル・差分（一覧で目印を付ける） */
  const activeDoc = $derived(repos.activeDoc(repos.focusedPane));
  const ctx: BranchMenuContext = $derived({ repos, repo, now });
  /** 選んでいる worktree のブランチの、いちばん新しい stash */
  const latestStash = $derived(current ? stashesOf(repo, current)[0] : undefined);

  function openMenu(e: MouseEvent | KeyboardEvent, items: MenuItem[]) {
    e.preventDefault();
    e.stopPropagation();
    menu = { ...menuPosition(e), items };
  }

  // 選んでいる worktree（branch モードでは current のブランチ）が変わったら、一覧の項目にあるキーボードの
  // フォーカス（青い囲み枠）も今選んでいる項目に移す（Ctrl+Shift+↑↓ などで切り替えたとき、前の項目に残らないように）
  let asideEl = $state<HTMLElement>();
  $effect(() => {
    void repo.selected;
    void current?.branch;
    void tick().then(() => {
      const focused = document.activeElement;
      if (!(focused instanceof HTMLElement) || !focused.classList.contains("item") || !asideEl?.contains(focused))
        return;
      const selected = asideEl.querySelector<HTMLElement>(".item.selected");
      if (selected && selected !== focused) selected.focus();
    });
  });
</script>

<aside id="worktree-sidebar" bind:this={asideEl}>
  <SidebarHeader
    {repo}
    {mode}
    {isGit}
    dirty={current?.dirty ?? 0}
    {now}
    {onmode}
    onfetch={() => repos.fetch(repo.id)}
    oncreateworktree={() => (creating = { repo, branch: "", remote: null })}
    {onhide}
  />
  {#if repo.error}<p class="error" title={repo.error}>{repo.error}</p>{/if}
  {#if repo.fetchError}<p class="error" title={repo.fetchError}>{tr("fetch に失敗:")} {repo.fetchError}</p>{/if}
  {#if repo.enclosingRepo}
    <p class="info">
      {tr(
        "このフォルダは git のリポジトリ {0} の中にあります。git の機能は、リポジトリを開くと使えます。",
        repo.enclosingRepo,
      )}
      <button onclick={() => void repos.openEnclosingRepo(repo.id)}>{tr("リポジトリを開く")}</button>
    </p>
  {/if}
  {#if gitMissing && repo.status?.kind === "git_missing"}
    <GitMissing
      text={gitMissing}
      install={repo.status.install}
      oninstall={() => repos.installGit(repo.id)}
      oncopy={(text) => repos.copy(text, tr("コマンド"))}
    />
  {/if}

  {#if mode === "search"}
    <SearchPanel
      targets={searchTargets}
      multiRepo={repos.list.length > 1}
      onopen={(repoId, path, line, preview, find) => repos.openFile(path, line, preview, repoId, find)}
      oncopy={(text, what) => repos.copy(text, what)}
      onreveal={(repoId, path) => repos.reveal(repoId, path, true)}
      onmenu={openMenu}
      focusRequest={searchFocus}
      bind:view={searchView}
      onreplace={(groups, pattern, replacement) => replaceSearch(repos, unsavedFile, groups, pattern, replacement)}
    />
  {:else if gone && (mode === "files" || mode === "changes")}
    <p class="info">
      {tr("選んでいる worktree は消えました（{0}）。", repo.selected)}
      <button onclick={() => repos.selectWorktree(repo.id, repos.mainPath(repo))}>
        {tr("メインの worktree に移る")}
      </button>
    </p>
  {:else if mode === "files"}
    <FileTree
      savedTick={repos.savedTick}
      distro={repos.distroName(repo.id)}
      root={repo.selected}
      gitDistro={isGit ? repo.distro : undefined}
      activePath={activeDoc?.kind === "file" ? activeDoc.path : null}
      onopen={(path, preview) => repos.openFile(path, null, preview, repo.id)}
      oncopy={(text, what) => repos.copy(text, what)}
      onreveal={(path, select) => repos.reveal(repo.id, path, select)}
      onmenu={openMenu}
    />
  {:else if isGit && mode === "changes"}
    <ReviewDrafts {repos} repoId={repo.id} worktree={repo.selected} {agentCli} {onagentcli} />
    <ChangesList
      savedTick={repos.savedTick}
      reviews={repos.reviews}
      repoId={repo.id}
      distro={repos.distroName(repo.id)}
      gitDistro={repo.distro}
      root={repo.selected}
      activePath={activeDoc?.kind === "diff" && activeDoc.repoId === repo.id && activeDoc.worktree === repo.selected
        ? activeDoc.path
        : null}
      ondiff={(c, preview, base) => repos.openDiff(repo.selected, c, preview, base)}
      onopen={(path) => repos.openFile(path, null, false, repo.id)}
      ondiscard={(list, all) => repos.discardAll(repo.id, repo.selected, list, all)}
      filtersOff={current?.filters_off ?? false}
      busy={!!repo.busy}
      op={opMark(repo, repo.selected)}
      {agentCli}
      {onagentcli}
      onreveal={(path) => repos.reveal(repo.id, path, true)}
      onask={(files) => repos.askToResolve(repo.id, repo.selected, files, agentCli)}
      onreview={(base, files) =>
        void askReview(repos, { agentCli, setAgentCli: onagentcli }, repo.id, repo.selected, base, files)}
      onstash={current ? () => stash(ctx, current.path) : null}
      onpop={current && latestStash ? () => repos.stashPop(repo.id, current.path, latestStash) : null}
      popTitle={latestStash ? `${latestStash.subject}（${relativeTime(latestStash.time, now)}）` : ""}
      oncopy={(text, what) => repos.copy(text, what)}
      onmenu={openMenu}
      bind:scope={changesScope}
    />
  {:else if isGit && mode === "branch"}
    <BranchList
      {repos}
      {repo}
      {current}
      {now}
      onmenu={openMenu}
      oncreateworktree={(branch, remote) => (creating = { repo, branch, remote })}
      {agentCli}
      {onagentcli}
      {countRunning}
      bind:view={branchView}
    />
  {:else}
    <WorktreeList
      {repos}
      {repo}
      {now}
      onmenu={openMenu}
      menuOpen={menu !== null}
      {agentCli}
      {onagentcli}
      {countRunning}
    />
  {/if}
</aside>

{#if menu}
  <ContextMenu x={menu.x} y={menu.y} items={menu.items} onclose={() => (menu = null)} />
{/if}
{#if creating}
  {@const target = creating.repo}
  <WorktreeCreate
    repo={target}
    initialBranch={creating.branch}
    initialRemote={creating.remote}
    {agentCli}
    onsubmit={(request, cli) => {
      onagentcli(cli);
      repos.askToCreateWorktree(target.id, request, cli);
    }}
    onclose={() => (creating = null)}
  />
{/if}

<style>
  aside {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    border-right: 1px solid var(--border);
    background: var(--sidebar);
  }
  .info {
    margin: 0 8px 6px;
    padding: 6px 8px;
    border-radius: 6px;
    background: color-mix(in srgb, var(--info) 12%, transparent);
    font-size: 12px;
    line-height: 1.5;
  }
  .info button {
    display: block;
    margin-top: 4px;
  }
  .error {
    margin: 0 8px 6px;
    padding: 4px 8px;
    border-radius: 6px;
    background: color-mix(in srgb, var(--danger) 12%, transparent);
    color: var(--danger);
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
