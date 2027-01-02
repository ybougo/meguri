<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import { tick } from "svelte";
  import { menuPosition, type MenuItem, type MenuState } from "$lib/domain/menu";
  import { relativeTime } from "$lib/domain/time";
  import type { SidebarMode } from "$lib/domain/settings";
  import type { AgentCli } from "$lib/domain/agent";
  import type { ChangesScope } from "$lib/domain/changes";
  import type { Stash } from "$lib/ipc/git";
  import { stash, stashesOf, type BranchMenuContext } from "$lib/state/branchMenu";
  import { askCommit, askReview } from "$lib/state/agentRequests";
  import {
    attentionCount,
    baseName,
    changedWorktrees,
    currentWorktree,
    gitMissingText,
    opMark,
    worktreeLabel,
    type Repo,
    type Repos,
  } from "$lib/state/repos.svelte";
  import ContextMenu from "$lib/components/common/ContextMenu.svelte";
  import FileTree from "$lib/components/sidebar/FileTree.svelte";
  import ChangedWorktrees from "$lib/components/sidebar/ChangedWorktrees.svelte";
  import ChiefPanel from "$lib/components/sidebar/ChiefPanel.svelte";
  import ChangesList from "$lib/components/sidebar/ChangesList.svelte";
  import ReviewDrafts from "$lib/components/sidebar/ReviewDrafts.svelte";
  import SearchPanel, { newSearchView, type SearchTarget } from "$lib/components/sidebar/SearchPanel.svelte";
  import { replaceSearch } from "$lib/app/replace";
  import BranchList, { newBranchListView } from "$lib/components/sidebar/BranchList.svelte";
  import WorktreeList from "$lib/components/sidebar/WorktreeList.svelte";
  import GitMissing from "$lib/components/sidebar/GitMissing.svelte";
  import BranchCreate from "$lib/components/sidebar/BranchCreate.svelte";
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
    /** URL を既定のブラウザで開く */
    onopenurl: (url: string) => void;
  }
  let {
    repos,
    repo,
    mode,
    onmode,
    onhide,
    now,
    agentCli,
    onagentcli,
    searchFocus,
    unsavedFile,
    countRunning,
    onopenurl,
  }: Props = $props();

  let menu = $state<MenuState | null>(null);
  /** メニューを出している一覧の項目（印を付ける） */
  let menuTarget: HTMLElement | null = null;
  /** worktree を作るダイアログ（最初に入れておく branch 名）。閉じていれば null */
  let creating = $state<{ repo: Repo; branch: string; remote: string | null } | null>(null);
  /** branch を作るダイアログ（切り替える worktree と、最初に入れておく作成元）。閉じていれば null */
  let branching = $state<{ repo: Repo; path: string; start: string | null } | null>(null);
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
  /**
   * 「変更」の一覧で見ている、選んでいるものとは別の worktree（区画の worktree は切り替えない）。from は見始めたときに
   * 選んでいた worktree で、選び直したらそちらの変更に戻す
   */
  let viewing = $state<{ repoId: number; from: string; path: string } | null>(null);
  // 選び直したら忘れる（元の worktree に戻ったときに、前に見ていたものの変更に戻らないように）
  $effect(() => {
    void repo.id;
    void repo.selected;
    viewing = null;
  });
  const worktrees = $derived(repo.status?.kind === "repo" ? repo.status.worktrees : []);
  /** 「変更」の一覧に出す worktree */
  const viewed = $derived(
    viewing?.repoId === repo.id && viewing.from === repo.selected
      ? worktrees.find((w) => w.path === viewing?.path && !w.prunable)
      : undefined,
  );
  const shown = $derived(viewed ?? current);
  const shownPath = $derived(shown?.path ?? repo.selected);
  const changed = $derived(changedWorktrees(repo, shownPath, repos.pinnedNames(repo, "worktree")));
  /** 「変更」の一覧に出している worktree のブランチの、いちばん新しい stash */
  const latestStash = $derived(shown ? stashesOf(repo, shown)[0] : undefined);

  /**
   * stash を pop する操作。メニューを開いている間に branch の切り替えや新しい stash で対象が変わっていたら、pop せずに
   * 知らせる（出していた件名と違うものや、別の branch のものを pop しないように）
   */
  function popOf(repoId: number, path: string, target: Stash) {
    return async () => {
      if (repo.id !== repoId || shown?.path !== path || latestStash?.hash !== target.hash) {
        repos.notify(tr("pop する stash が変わったので、pop しませんでした"), true);
        return false;
      }
      return repos.stashPop(repoId, path, target);
    };
  }

  /**
   * branch を作るダイアログを開く。作って切り替えるのは、どの worktree を選んでいてもメインの worktree（ほかの worktree は
   * 1 つの作業に 1 つの branch で使い、新しい作業には worktree を作るため）。target はメニューを作ったときのリポジトリ
   * （開いたまま別のリポジトリに移っても、そちらで作らないように）
   */
  function openBranchCreate(target: Repo, start: string | null) {
    branching = { repo: target, path: repos.mainPath(target), start };
  }

  /** メインの worktree があるか（bare のリポジトリには、branch を切り替える作業ツリーがない） */
  const hasMain = $derived(repo.status?.kind === "repo" && repo.status.worktrees.some((w) => w.is_main && !w.bare));

  /** 見出しの + のメニュー: メインの worktree で branch を作る・worktree を作る（AI に頼む） */
  function createMenu(): MenuItem[] {
    const target = repo;
    const branch: MenuItem[] = [
      {
        label: tr("branch を作る…"),
        hint: worktreeLabel(target, repos.mainPath(target)),
        action: () => openBranchCreate(target, null),
      },
    ];
    return [
      ...(hasMain ? branch : []),
      {
        label: tr("worktree を作る…"),
        hint: tr("AI に頼む"),
        action: () => (creating = { repo: target, branch: "", remote: null }),
      },
    ];
  }

  function openMenu(e: MouseEvent | KeyboardEvent, items: MenuItem[]) {
    e.preventDefault();
    e.stopPropagation();
    menu = { ...menuPosition(e), items };
    // メニューを出している間は、どの項目のメニューかを印で示す（マウスを外すと hover の色が消え、分からなくなるため）
    menuTarget?.classList.remove("menu-target");
    menuTarget = e.currentTarget instanceof HTMLElement ? e.currentTarget.closest<HTMLElement>(".item") : null;
    menuTarget?.classList.add("menu-target");
  }

  function closeMenu() {
    menu = null;
    menuTarget?.classList.remove("menu-target");
    menuTarget = null;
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
    attention={attentionCount(repos.chiefs.current)}
    {now}
    {onmode}
    onfetch={() => repos.fetch(repo.id)}
    oncreate={(e) => openMenu(e, createMenu())}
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

  <!-- 選んでいる worktree が消えたときも、ほかの worktree の変更を見られるように出す -->
  {#if isGit && mode === "changes" && changed.length > 0}
    <ChangedWorktrees
      items={changed}
      shown={shownPath}
      onshow={(path) => (viewing = { repoId: repo.id, from: repo.selected, path })}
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
  {:else if gone && (mode === "files" || (mode === "changes" && !viewed))}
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
    <ReviewDrafts {repos} repoId={repo.id} worktree={shownPath} {agentCli} {onagentcli} />
    <ChangesList
      savedTick={repos.savedTick}
      reviews={repos.reviews}
      repoId={repo.id}
      distro={repos.distroName(repo.id)}
      gitDistro={repo.distro}
      root={shownPath}
      activePath={activeDoc?.kind === "diff" && activeDoc.repoId === repo.id && activeDoc.worktree === shownPath
        ? activeDoc.path
        : null}
      ondiff={(c, preview, base) => repos.openDiff(shownPath, c, preview, base)}
      onopen={(path) => repos.openFile(path, null, false, repo.id)}
      ondiscard={(list, all) => repos.discardAll(repo.id, shownPath, list, all)}
      filtersOff={shown?.filters_off ?? false}
      busy={!!repo.busy}
      op={opMark(repo, shownPath)}
      {agentCli}
      {onagentcli}
      onreveal={(path) => repos.reveal(repo.id, path, true)}
      onask={(files) => repos.askToResolve(repo.id, shownPath, files, agentCli)}
      onreview={(base, files) =>
        void askReview(repos, { agentCli, setAgentCli: onagentcli }, repo.id, shownPath, base, files)}
      oncommit={(files) => {
        const confirmed = { branch: shown?.branch ?? null, head: shown?.head ?? null };
        void askCommit(repos, { agentCli, setAgentCli: onagentcli }, repo.id, shownPath, confirmed, files);
      }}
      onstash={shown ? () => stash(ctx, shown.path) : null}
      onpop={shown && latestStash ? popOf(repo.id, shown.path, latestStash) : null}
      popTitle={latestStash ? `${latestStash.subject}（${relativeTime(latestStash.time, now)}）` : ""}
      oncopy={(text, what) => repos.copy(text, what)}
      onmenu={openMenu}
      bind:scope={changesScope}
    />
  {:else if isGit && mode === "chief"}
    <ChiefPanel {repos} {repo} {agentCli} {onagentcli} />
  {:else if isGit && mode === "branch"}
    <BranchList
      {repos}
      {repo}
      {current}
      {now}
      onmenu={openMenu}
      oncreateworktree={(target, branch, remote) => (creating = { repo: target, branch, remote })}
      oncreatebranch={hasMain ? openBranchCreate : undefined}
      {agentCli}
      {onagentcli}
      {countRunning}
      {onopenurl}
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
      {onopenurl}
    />
  {/if}
</aside>

{#if menu}
  <ContextMenu x={menu.x} y={menu.y} items={menu.items} onclose={closeMenu} />
{/if}
{#if branching}
  {@const target = branching.repo}
  {@const path = branching.path}
  <BranchCreate
    repo={target}
    {path}
    initialStart={branching.start}
    onsubmit={(name, start) => void repos.createBranch(target.id, path, name, start)}
    onclose={() => (branching = null)}
  />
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
