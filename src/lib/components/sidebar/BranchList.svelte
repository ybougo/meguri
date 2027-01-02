<script module lang="ts">
  /**
   * 絞り込みと欄の開閉。モードを切り替えて一覧を出し直しても残すよう、持ち主は左の一覧（Sidebar）にする
   * （リポジトリをすべて閉じて左の一覧が消えたら、一緒に消える）
   */
  export interface BranchListView {
    filter: string;
    /** remote の欄を全部出すか（絞り込んでいないときは新しいものだけ出す） */
    showAllRemotes: boolean;
    /** 欄を開いているか。絞り込んでいる間は、たたんでいても一致するものを出す */
    localOpen: boolean;
    remoteOpen: boolean;
  }

  export function newBranchListView(): BranchListView {
    return { filter: "", showAllRemotes: false, localOpen: true, remoteOpen: true };
  }
</script>

<script lang="ts">
  import Spinner from "$lib/components/common/Spinner.svelte";
  import "$lib/components/sidebar/list.css";
  import { tr } from "$lib/i18n/i18n.svelte";
  import { tick } from "svelte";
  import type { Worktree } from "$lib/ipc/git";
  import { pinnedFirst } from "$lib/domain/order";
  import { onItemKey, type MenuItem } from "$lib/domain/menu";
  import {
    branchMenuItems,
    openBranch,
    openRemote,
    remoteMenuItems,
    upstreamLabel,
    type BranchMenuContext,
  } from "$lib/state/branchMenu";
  import { drag } from "$lib/state/drag.svelte";
  import { baseName, opMark, pullRequestOf, termsMark, type Repo, type Repos } from "$lib/state/repos.svelte";
  import type { AgentCli } from "$lib/domain/agent";
  import StatusMark from "$lib/components/common/StatusMark.svelte";
  import GitMark from "$lib/components/sidebar/GitMark.svelte";
  import NoteLine from "$lib/components/sidebar/NoteLine.svelte";
  import CommitLine from "$lib/components/sidebar/CommitLine.svelte";
  import PaneDot from "$lib/components/sidebar/PaneDot.svelte";
  import PullRequestMark from "$lib/components/sidebar/PullRequestMark.svelte";
  import UpstreamCounts from "$lib/components/sidebar/UpstreamCounts.svelte";

  interface Props {
    repos: Repos;
    repo: Repo;
    /** 選んでいる worktree（今いるブランチ） */
    current: Worktree | null;
    /** 相対時刻の基準 */
    now: number;
    onmenu: (e: MouseEvent | KeyboardEvent, items: MenuItem[]) => void;
    /** その branch で worktree を作るダイアログを開く */
    oncreateworktree: (repo: Repo, branch: string, remote: string | null) => void;
    /** start（branch の完全な ref 名）から branch を作るダイアログを開く（なければメニューに出さない） */
    oncreatebranch?: (repo: Repo, start: string) => void;
    /** 片付けを頼む CLI（最後に選んだもの） */
    agentCli: AgentCli;
    onagentcli: (cli: AgentCli) => void;
    /** worktree で動いているターミナルの数（裏のワークスペースのものも含める） */
    countRunning: (repo: Repo, path: string) => number;
    /** URL を既定のブラウザで開く */
    onopenurl: (url: string) => void;
    /** 絞り込みと欄の開閉（bind: で渡す） */
    view: BranchListView;
  }
  let {
    repos,
    repo,
    current,
    now,
    onmenu,
    oncreateworktree,
    oncreatebranch,
    agentCli,
    onagentcli,
    countRunning,
    onopenurl,
    view = $bindable(),
  }: Props = $props();

  let filterInput = $state<HTMLInputElement>();
  const REMOTE_LIMIT = 30;

  const ctx: BranchMenuContext = $derived({
    repos,
    repo,
    now,
    oncreateworktree,
    oncreatebranch,
    agentCli,
    onagentcli,
    countRunning: (path: string) => countRunning(repo, path),
  });

  const pinned = $derived(repos.pinnedNames(repo, "branch"));

  /** 手元のブランチ。今いるブランチを先頭に、ピン留めしたものを続け（ピン留めした順）、ほかは新しいコミットの順 */
  const branches = $derived.by(() => {
    if (repo.status?.kind !== "repo") return [];
    const all = repo.status.branches;
    const q = view.filter.trim().toLowerCase();
    const shown = q ? all.filter((b) => b.name.toLowerCase().includes(q)) : all;
    const head = current?.branch;
    const rest = shown.filter((b) => b.name !== head);
    return [...shown.filter((b) => b.name === head), ...pinnedFirst(rest, pinned, (b) => b.name)];
  });

  /** remote の欄。手元に対応するブランチがあるもの（同じ名前か、上流にしているもの）は出さない */
  const remoteMatches = $derived.by(() => {
    if (repo.status?.kind !== "repo") return [];
    const locals = repo.status.branches;
    const names = new Set(locals.map((b) => b.name));
    const upstreams = new Set(locals.map((b) => b.upstream?.name));
    const q = view.filter.trim().toLowerCase();
    return repo.status.remote_branches.filter(
      (rb) => !names.has(rb.branch) && !upstreams.has(rb.name) && (!q || rb.name.toLowerCase().includes(q)),
    );
  });
  const remotes = $derived(
    view.filter.trim() || view.showAllRemotes ? remoteMatches : remoteMatches.slice(0, REMOTE_LIMIT),
  );

  /** local の欄に出すもの。たたんでいても今いるブランチは出す（pull・reset を使うため） */
  const shownLocals = $derived(
    view.localOpen || view.filter.trim() ? branches : branches.filter((b) => b.name === current?.branch),
  );
  const shownRemotes = $derived(view.remoteOpen || view.filter.trim() ? remotes : []);

  /**
   * remote only の見出し: 下端に張り付いているとき（欄が見えていない）は、開いてその欄の先頭までスクロールする。
   * 欄が見えているときは、たたむ・開くを切り替える
   */
  async function onRemoteHeader(e: MouseEvent) {
    const li = (e.currentTarget as HTMLElement).closest("li")!;
    const list = li.closest("ul")!;
    // sticky の要素の offsetTop は張り付いた位置を返すので、一覧が末尾まで来ているかで判断する
    const atEnd = list.scrollTop + list.clientHeight >= list.scrollHeight - 2;
    const atBottomEdge = li.getBoundingClientRect().bottom >= list.getBoundingClientRect().bottom - 2;
    if (atEnd || !atBottomEdge) {
      view.remoteOpen = !view.remoteOpen;
      return;
    }
    view.remoteOpen = true;
    await tick();
    // 見出しの次（最初の remote の項目。sticky ではない）が見出しのすぐ下に来るようにする
    const first = li.nextElementSibling as HTMLElement | null;
    const top = first ? first.offsetTop - li.offsetHeight : list.scrollHeight;
    list.scrollTo({ top });
  }

  /** 使っている worktree のターミナルの、いちばん急ぎの状態 */
  function terminalsOf(path: string) {
    return termsMark(repos.group(repo, path)?.terms ?? []);
  }

  function track(name: string) {
    void repos.trackBranch(repo.id, name);
  }

  /**
   * 入力欄の Enter: 名前が一致するブランチ（手元 → remote の順）、絞り込みで 1 つに決まればそれ、
   * どれでもなければ入力した名前で切り替えを試す（まだ fetch していないブランチは fetch してから）
   */
  function submitFilter(e: SubmitEvent) {
    e.preventDefault();
    const name = view.filter.trim();
    if (!name) return;
    // 絞り込みを消すと一覧も絞り込む前に戻るので、消す前の一覧で決める
    const locals = branches;
    const remoteList = remoteMatches;
    view.filter = "";
    const local =
      locals.find((b) => b.name === name) ?? (locals.length === 1 && remoteList.length === 0 ? locals[0] : null);
    if (local) return void repos.switchBranch(repo.id, local.name);
    const remote =
      remoteList.find((rb) => rb.name === name || rb.branch === name) ??
      (locals.length === 0 && remoteList.length === 1 ? remoteList[0] : null);
    if (remote) return track(remote.name);
    void repos.switchBranch(repo.id, name);
  }

  /** 貼り付けた文字の前後の空白を落とす（GitHub からコピーしたブランチ名など） */
  function onPaste(e: ClipboardEvent) {
    const text = e.clipboardData?.getData("text");
    if (text == null) return;
    e.preventDefault();
    view.filter = text.trim();
  }
</script>

{#snippet section(
  label: string,
  count: number,
  open: boolean,
  toggle: (e: MouseEvent) => void,
  title: string,
  pinBottom = false,
)}
  <!-- 見出しはスクロールしても端に張り付く（remote only は下端にも。local が多くても存在が見えるように） -->
  <li class="section" class:pin-bottom={pinBottom}>
    <button class="fold" {title} aria-expanded={open} onclick={toggle}>
      <span class="chev" aria-hidden="true">{open ? "▾" : "▸"}</span>
      <span class="label">{label}</span>
      <span class="count">{count}</span>
    </button>
  </li>
{/snippet}

<form class="filter" onsubmit={submitFilter}>
  <input
    bind:this={filterInput}
    bind:value={view.filter}
    onpaste={onPaste}
    onkeydown={(e) => e.key === "Escape" && (view.filter = "")}
    placeholder={tr("ブランチ名で絞り込み・Enter で切り替え")}
    spellcheck="false"
    autocomplete="off"
  />
  {#if view.filter}
    <button
      type="button"
      class="clear"
      title={tr("消す（Esc）")}
      aria-label={tr("入力を消す")}
      onclick={() => {
        view.filter = "";
        filterInput?.focus();
      }}
    >
      ×
    </button>
  {/if}
</form>
<ul class="wt-list">
  {#if !view.filter.trim()}
    {@render section(
      "local",
      branches.length,
      view.localOpen,
      () => (view.localOpen = !view.localOpen),
      tr("手元のブランチ"),
    )}
  {/if}
  {#each shownLocals as b (b.name)}
    {@const isCurrent = b.name === current?.branch}
    {@const elsewhere = b.worktree && b.worktree !== repo.selected ? b.worktree : null}
    {@const primary = isCurrent ? null : () => void openBranch(ctx, b, current)}
    {@const pr = pullRequestOf(repo, b.name)}
    {@const terms = b.worktree ? terminalsOf(b.worktree) : null}
    {@const inPane = !isCurrent && b.worktree != null && repos.isShown(repo.id, b.worktree)}
    {@const menu = (e: MouseEvent | KeyboardEvent) => onmenu(e, branchMenuItems(ctx, b, current))}
    <li>
      <div
        class="item"
        class:selected={isCurrent}
        role="button"
        tabindex="0"
        onpointerdown={(e) => {
          if (b.worktree) drag.start(e, { kind: "worktree", repoId: repo.id, path: b.worktree }, b.name);
        }}
        title={isCurrent
          ? tr("{0}（右クリックで pull・reset・コピー）", b.name)
          : elsewhere
            ? tr("{0}（{1} で使用中。クリックでその worktree に移る）", b.name, elsewhere)
            : tr("{0}（クリックで切り替え）", b.name)}
        onclick={() => primary?.()}
        oncontextmenu={menu}
        onkeydown={(e) => onItemKey(e, primary, () => menu(e))}
      >
        <span class="row">
          {#if terms}<StatusMark status={terms.status} unread={terms.unread} />{/if}
          <span class="branch">{b.name}</span>
          {#if b.worktree}{@const op = opMark(repo, b.worktree)}{#if op}<span class="tag busy" class:failed={op.failed}>
                {#if op.busy}<Spinner />{/if}
                {op.text}
              </span>{/if}{/if}
          {#if isCurrent}<span class="tag current">current</span>{/if}
          {#if pinned.includes(b.name)}<span class="tag" title={tr("ピン留め")}>📌</span>{/if}
          {#if elsewhere}<span class="tag" title={elsewhere}>wt: {baseName(elsewhere)}</span>{/if}
          <!-- PR が merged なら、同じ意味の印を 2 つ並べない -->
          {#if b.merged && pr?.state !== "merged"}<GitMark
              kind="merged"
              title={tr("merged: 既定のブランチにマージ済み")}
            />{/if}
          {#if b.upstream}
            <span class="tag link" title={tr("{0} を追跡しています", b.upstream.name)}>
              ⇄ {upstreamLabel(b.name, b.upstream.name)}
            </span>
          {:else if b.upstream_gone}
            <GitMark kind="gone" title={tr("gone: 追跡していた remote のブランチが消えています")} />
          {:else}
            <GitMark kind="local" title={tr("local only: remote のブランチを追跡していません（push していない）")} />
          {/if}
          {#if pr}<PullRequestMark {pr} merged={b.merged} onopen={onopenurl} />{/if}
          <span class="meta">
            {#if isCurrent && current && current.dirty > 0}<span
                class="dirty"
                title={tr("未コミットの変更（untracked を含む）")}
              >
                {tr("変更")}
                {current.dirty}
              </span>{/if}
            <UpstreamCounts up={b.upstream} />
            {#if inPane}<PaneDot />{/if}
          </span>
        </span>
        {#if b.worktree}<NoteLine text={repos.noteOf(repo, b.worktree)} />{/if}
        {#if b.commit}<CommitLine commit={b.commit} {now} oncopy={(text, what) => repos.copy(text, what)} />{/if}
      </div>
    </li>
  {:else}
    {#if !view.filter}<li class="none">{tr("ブランチがありません")}</li>{/if}
  {/each}

  {#if remoteMatches.length > 0}
    {@render section(
      "remote only",
      remoteMatches.length,
      view.remoteOpen,
      onRemoteHeader,
      tr("手元に対応するブランチがない remote のブランチ"),
      true,
    )}
    {#each shownRemotes as rb (rb.name)}
      {@const go = () => void openRemote(ctx, rb, current)}
      {@const menu = (e: MouseEvent | KeyboardEvent) => onmenu(e, remoteMenuItems(ctx, rb))}
      <li>
        <div
          class="item"
          role="button"
          tabindex="0"
          title={tr("{0}（クリックで追跡ブランチを作って切り替え）", rb.name)}
          onclick={go}
          oncontextmenu={menu}
          onkeydown={(e) => onItemKey(e, go, () => menu(e))}
        >
          <span class="row">
            <span class="branch remote"><span class="prefix">{rb.remote}/</span>{rb.branch}</span>
          </span>
          {#if rb.commit}<CommitLine commit={rb.commit} {now} oncopy={(text, what) => repos.copy(text, what)} />{/if}
        </div>
      </li>
    {/each}
    {#if shownRemotes.length > 0 && remotes.length < remoteMatches.length}
      <li>
        <button class="more" onclick={() => (view.showAllRemotes = true)}>
          {tr("さらに表示（残り {0}）", remoteMatches.length - remotes.length)}
        </button>
      </li>
    {/if}
  {/if}

  {#if view.filter.trim() && branches.length === 0 && remoteMatches.length === 0}
    <li class="none">
      {tr(
        "「{0}」に一致するブランチはありません。Enter で切り替えを試します（未取得なら fetch します）",
        view.filter.trim(),
      )}
    </li>
  {/if}
</ul>

<style>
  .filter {
    position: relative;
    padding: 0 8px 6px;
  }
  .filter input {
    width: 100%;
    padding-right: 26px;
    background: var(--panel);
    font-size: 12px;
  }
  .clear {
    position: absolute;
    top: 3px;
    right: 12px;
    width: 20px;
    height: 20px;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: var(--muted);
    font-size: 14px;
    line-height: 20px;
  }
  .clear:hover {
    background: var(--sidebar-hover);
    color: var(--text);
  }
  .tag.link {
    flex: 0 4 auto;
    min-width: 0;
    max-width: 45%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tag.current {
    background: color-mix(in srgb, var(--accent) 15%, transparent);
    color: var(--accent);
  }
  .branch.remote {
    font-weight: normal;
  }
  .prefix {
    color: var(--muted);
  }
  .section {
    position: sticky;
    top: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 -6px;
    padding: 6px 6px 3px;
    background: var(--sidebar);
  }
  .section.pin-bottom {
    bottom: 0;
    margin-top: 4px;
    padding-bottom: 6px;
    border-top: 1px solid var(--border);
    box-shadow: 0 -4px 8px -6px var(--shadow);
  }
  .section:first-child {
    padding-top: 0;
  }
  .section::after {
    flex: 1;
    height: 1px;
    background: var(--border);
    content: "";
  }
  .fold {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 8px 2px 4px;
    border: none;
    border-radius: 7px;
    background: transparent;
    color: var(--text);
    font-size: 12px;
    font-weight: 600;
  }
  .fold:hover {
    background: var(--sidebar-hover);
  }
  .chev {
    width: 12px;
    font-size: 13px;
    line-height: 1;
    text-align: center;
  }
  .fold .label {
    line-height: 16px;
  }
  .fold .count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 16px;
    padding: 0 6px;
    border-radius: 8px;
    font-family: var(--mono);
    line-height: 16px;
    background: var(--sidebar-hover);
    color: var(--muted);
    font-size: 11px;
    font-weight: normal;
  }
  .fold:hover .count {
    background: var(--panel);
  }
  .more {
    width: 100%;
    margin-top: 2px;
    padding: 4px;
    border: none;
    background: transparent;
    color: var(--accent);
    font-size: 12px;
  }
  .more:hover {
    background: var(--sidebar-hover);
  }
</style>
