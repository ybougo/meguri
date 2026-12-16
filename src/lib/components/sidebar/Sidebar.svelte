<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import { askConfirm } from "$lib/state/confirm.svelte";
  import { tick } from "svelte";
  import ContextMenu from "$lib/components/common/ContextMenu.svelte";
  import type { Branch, Commit, RemoteBranch, Stash, Upstream, Worktree } from "$lib/ipc/git";
  import { isMenuKey, menuPosition, type MenuItem, type MenuState } from "$lib/domain/menu";
  import {
    baseName,
    currentWorktree,
    termsMark,
    worktreeItems,
    type Repo,
    type Repos,
    type WorktreeItem,
  } from "$lib/state/repos.svelte";
  import type { SidebarMode } from "$lib/domain/settings";
  import { drag } from "$lib/state/drag.svelte";
  import StatusMark from "$lib/components/common/StatusMark.svelte";
  import FileTree from "$lib/components/sidebar/FileTree.svelte";
  import ChangesList from "$lib/components/sidebar/ChangesList.svelte";
  import { relativeTime } from "$lib/domain/time";
  import type { AgentCli } from "$lib/domain/agent";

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
  }
  let { repos, repo, mode, onmode, onhide, now, agentCli, onagentcli }: Props = $props();

  let filter = $state("");
  let filterInput = $state<HTMLInputElement>();
  /** remote の欄を全部出すか（絞り込んでいないときは新しいものだけ出す） */
  let showAllRemotes = $state(false);
  const REMOTE_LIMIT = 30;
  /** 欄を開いているか。絞り込んでいる間は、たたんでいても一致するものを出す */
  let localOpen = $state(true);
  let remoteOpen = $state(true);
  let menu = $state<MenuState | null>(null);

  const isGit = $derived(repo.status?.kind === "repo");
  const current = $derived(currentWorktree(repo));
  /** フォーカスしている区画で出しているファイル・差分（一覧で目印を付ける） */
  const activeDoc = $derived(repos.activeDoc(repos.focusedPane));
  const items = $derived(worktreeItems(repo));
  /** 選んでいる worktree のブランチの、いちばん新しい stash */
  const latestStash = $derived(current ? stashesOf(current)[0] : undefined);

  /** ブランチモードの一覧。今いるブランチを先頭に、ほかは新しいコミットの順 */
  const branches = $derived.by(() => {
    if (repo.status?.kind !== "repo") return [];
    const all = repo.status.branches;
    const q = filter.trim().toLowerCase();
    const shown = q ? all.filter((b) => b.name.toLowerCase().includes(q)) : all;
    const head = current?.branch;
    return [...shown.filter((b) => b.name === head), ...shown.filter((b) => b.name !== head)];
  });

  /** remote の欄。手元に対応するブランチがあるもの（同じ名前か、上流にしているもの）は出さない */
  const remoteMatches = $derived.by(() => {
    if (repo.status?.kind !== "repo") return [];
    const locals = repo.status.branches;
    const names = new Set(locals.map((b) => b.name));
    const upstreams = new Set(locals.map((b) => b.upstream?.name));
    const q = filter.trim().toLowerCase();
    return repo.status.remote_branches.filter(
      (rb) => !names.has(rb.branch) && !upstreams.has(rb.name) && (!q || rb.name.toLowerCase().includes(q)),
    );
  });
  const remotes = $derived(filter.trim() || showAllRemotes ? remoteMatches : remoteMatches.slice(0, REMOTE_LIMIT));

  /** local の欄に出すもの。たたんでいても今いるブランチは出す（pull・reset を使うため） */
  const shownLocals = $derived(
    localOpen || filter.trim() ? branches : branches.filter((b) => b.name === current?.branch),
  );
  const shownRemotes = $derived(remoteOpen || filter.trim() ? remotes : []);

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
      remoteOpen = !remoteOpen;
      return;
    }
    remoteOpen = true;
    await tick();
    // 見出しの次（最初の remote の項目。sticky ではない）が見出しのすぐ下に来るようにする
    const first = li.nextElementSibling as HTMLElement | null;
    const top = first ? first.offsetTop - li.offsetHeight : list.scrollHeight;
    list.scrollTo({ top });
  }

  function terminalsOf(path: string) {
    const terms = repos.group(repo, path)?.terms ?? [];
    return { running: terms.filter((t) => !t.exited).length, ...termsMark(terms) };
  }

  function fetchTitle(): string {
    if (repo.fetching) return tr("fetch 中…");
    const last = repo.fetchedAt
      ? tr("最後の fetch: {0}", relativeTime(repo.fetchedAt / 1000, now))
      : tr("まだ fetch していません");
    return `git fetch（${last}）`;
  }

  function openMenu(e: MouseEvent | KeyboardEvent, items: MenuItem[]) {
    e.preventDefault();
    e.stopPropagation();
    menu = { ...menuPosition(e), items };
  }

  /** 項目のキー操作: Enter・Space は action（切り替えなど）、メニューキー・Shift+F10 はメニュー */
  function onItemKey(e: KeyboardEvent, action: (() => void) | null, items: () => MenuItem[]) {
    if (isMenuKey(e)) {
      openMenu(e, items());
    } else if (action && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      action();
    }
  }

  function copyItems(name: string | null, c: Commit | null, nameLabel = tr("ブランチ名")): MenuItem[] {
    const items: MenuItem[] = [];
    if (name)
      items.push({ label: tr("{0}をコピー", nameLabel), hint: name, action: () => repos.copy(name, nameLabel) });
    if (c) {
      items.push({ label: tr("ハッシュをコピー"), hint: c.hash, action: () => repos.copy(c.hash, tr("ハッシュ")) });
      items.push({
        label: tr("コミット名をコピー"),
        hint: c.subject,
        action: () => repos.copy(c.subject, tr("コミット名")),
      });
    }
    return items;
  }

  /** pull・reset。上流がないときは出さない */
  function syncItems(path: string, label: string, w: Worktree): MenuItem[] {
    const up = w.upstream;
    if (!up) return [];
    return [
      {
        label: up.behind > 0 ? tr("pull（{0} 個取り込む）", up.behind) : "pull",
        hint: "git pull --ff-only",
        disabled: !!repo.busy,
        action: () => pull(path),
      },
      {
        label: tr("reset（{0} に合わせる）", up.name),
        hint: "git reset --hard",
        danger: true,
        // ブランチ・HEAD・上流のコミットが分からないと、確認したものに合わせられないので出さない
        disabled: !!repo.busy || !w.branch || !w.head || !up.hash,
        action: () => reset(path, label, w, up),
      },
      "separator",
    ];
  }

  /** worktree のブランチで作った stash（新しい順。detached HEAD なら detached で作ったもの） */
  function stashesOf(w: Worktree): Stash[] {
    const s = repo.status;
    return s?.kind === "repo" ? s.stashes.filter((st) => st.branch === w.branch) : [];
  }

  /** stash・stash pop。確認もメッセージの入力もせずにすぐ動かす（どちらも元に戻せる） */
  function stashItems(path: string, w: Worktree): MenuItem[] {
    const latest = stashesOf(w)[0];
    return [
      {
        label: w.dirty > 0 ? tr("stash（変更 {0} 件）", w.dirty) : "stash",
        hint: "git stash -u",
        disabled: !!repo.busy || w.dirty === 0,
        action: () => void stash(path),
      },
      {
        label: latest ? tr("stash pop（{0}の stash）", relativeTime(latest.time, now)) : "stash pop",
        hint: "git stash pop",
        disabled: !!repo.busy || !latest,
        action: () => latest && void stashPop(path, latest),
      },
      "separator",
    ];
  }

  function gitKrakenItem(path: string): MenuItem[] {
    if (!repos.hasGitKraken) return [];
    return [
      "separator",
      { label: tr("GitKraken で開く"), hint: baseName(path), action: () => repos.openGitKraken(repo.id, path) },
    ];
  }

  function branchMenu(b: Branch): MenuItem[] {
    const isCurrent = b.name === current?.branch;
    return [
      ...(isCurrent && current ? syncItems(current.path, b.name, current) : []),
      ...(isCurrent && current ? stashItems(current.path, current) : []),
      ...copyItems(b.name, b.commit),
      ...gitKrakenItem(repo.selected),
    ];
  }

  function remoteMenu(rb: RemoteBranch): MenuItem[] {
    return [
      ...copyItems(rb.branch, rb.commit),
      { label: tr("remote 名つきでコピー"), hint: rb.name, action: () => repos.copy(rb.name, tr("ブランチ名")) },
      ...gitKrakenItem(repo.selected),
    ];
  }

  function worktreeMenu(it: WorktreeItem): MenuItem[] {
    const w = it.wt;
    return [
      ...(w ? syncItems(it.path, branchLabel(it), w) : []),
      ...(w && !it.missing ? stashItems(it.path, w) : []),
      ...copyItems(w?.branch ?? null, w?.commit ?? null),
      { label: tr("パスをコピー"), hint: it.path, action: () => repos.copy(it.path, tr("パス")) },
      ...(it.missing
        ? []
        : [{ label: tr("エクスプローラーで開く"), action: () => repos.reveal(repo.id, it.path, false) }]),
      ...(w && !it.missing ? gitKrakenItem(it.path) : []),
    ];
  }

  function stash(path: string): Promise<boolean> {
    return repos.runOp(repo.id, path, { op: "stash" }, "stash");
  }

  function stashPop(path: string, st: Stash): Promise<boolean> {
    return repos.stashPop(repo.id, path, st);
  }

  function pull(path: string) {
    void repos.runOp(repo.id, path, { op: "pull" }, "pull");
  }

  /**
   * 上流に合わせる。確認したときのブランチ・HEAD・上流のコミットを渡し、確認している間にエージェントがブランチを
   * 切り替えたりコミットしたりしていれば、バックエンドが reset せずに止める（確認していないものを消さないように）
   */
  async function reset(path: string, label: string, w: Worktree, up: Upstream) {
    const { branch, head, dirty } = w;
    const upstream = up.hash;
    if (!branch || !head || !upstream) return;
    const lost = [
      dirty > 0 ? tr("・未コミットの変更（{0} 件。untracked のファイルは残ります）", dirty) : "",
      up.ahead > 0 ? tr("・push していないコミット {0} 個", up.ahead) : "",
    ].filter(Boolean);
    const detail = lost.length > 0 ? tr("\n\n次のものが消えます:\n{0}", lost.join("\n")) : "";
    const message = tr(
      "「{0}」を {1} に合わせます（git reset --hard）。{2}\n\nよろしいですか？",
      label,
      up.name,
      detail,
    );
    if (!(await askConfirm(message, { ok: "reset", danger: true }))) return;
    void repos.runOp(repo.id, path, { op: "reset_to_upstream", branch, head, upstream }, "reset");
  }

  /** 追跡先の表示。同じ名前なら remote 名だけ（origin/feat/x → origin）、違えば全部 */
  function upstreamLabel(branch: string, upstream: string): string {
    return upstream.endsWith(`/${branch}`) ? upstream.slice(0, -(branch.length + 1)) : upstream;
  }

  function track(rb: RemoteBranch) {
    void repos.trackBranch(repo.id, rb.name);
  }

  /**
   * 入力欄の Enter: 名前が一致するブランチ（手元 → remote の順）、絞り込みで 1 つに決まればそれ、
   * どれでもなければ入力した名前で切り替えを試す（まだ fetch していないブランチは fetch してから）
   */
  function submitFilter(e: SubmitEvent) {
    e.preventDefault();
    const name = filter.trim();
    if (!name) return;
    // 絞り込みを消すと一覧も絞り込む前に戻るので、消す前の一覧で決める
    const locals = branches;
    const remoteList = remoteMatches;
    filter = "";
    const local =
      locals.find((b) => b.name === name) ?? (locals.length === 1 && remoteList.length === 0 ? locals[0] : null);
    if (local) return void repos.switchBranch(repo.id, local.name);
    const remote =
      remoteList.find((rb) => rb.name === name || rb.branch === name) ??
      (locals.length === 0 && remoteList.length === 1 ? remoteList[0] : null);
    if (remote) return track(remote);
    void repos.switchBranch(repo.id, name);
  }

  /** 貼り付けた文字の前後の空白を落とす（GitHub からコピーしたブランチ名など） */
  function onPaste(e: ClipboardEvent) {
    const text = e.clipboardData?.getData("text");
    if (text == null) return;
    e.preventDefault();
    filter = text.trim();
  }

  function branchLabel(it: WorktreeItem): string {
    const w = it.wt;
    if (!w) return baseName(it.path);
    if (w.branch) return w.branch;
    return `(detached) ${w.head?.slice(0, 7) ?? ""}`;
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

{#snippet paneDot()}
  <span class="pane-dot" title={tr("ほかの区画に出しています")}></span>
{/snippet}

{#snippet upstreamCounts(up: Upstream | null)}
  {#if up}
    {#if up.ahead > 0}<span class="ahead" title={tr("{0} より {1} 先行", up.name, up.ahead)}>↑{up.ahead}</span>{/if}
    {#if up.behind > 0}<span class="behind" title={tr("{0} に新しいコミットが {1} 個", up.name, up.behind)}>
        ↓{up.behind}
      </span>{/if}
  {/if}
{/snippet}

{#snippet commitLine(c: Commit)}
  <span class="sub">
    <button
      class="hash"
      title={tr("ハッシュをコピー")}
      onclick={(e) => {
        e.stopPropagation();
        void repos.copy(c.hash, tr("ハッシュ"));
      }}
    >
      {c.hash}
    </button>
    <span class="subject" title={c.subject}>{c.subject}</span>
    <span class="time">{relativeTime(c.time, now)}</span>
  </span>
{/snippet}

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

<aside id="worktree-sidebar" bind:this={asideEl}>
  <header>
    {#if isGit}
      <div class="modes" role="tablist">
        <button
          class:on={mode === "branch"}
          role="tab"
          aria-selected={mode === "branch"}
          onclick={() => onmode("branch")}
        >
          branch
        </button>
        <button
          class:on={mode === "worktree"}
          role="tab"
          aria-selected={mode === "worktree"}
          onclick={() => onmode("worktree")}
        >
          worktree
        </button>
        <button
          class:on={mode === "files"}
          role="tab"
          aria-selected={mode === "files"}
          title={tr("ファイル（Ctrl+Shift+E）")}
          onclick={() => onmode("files")}
        >
          {tr("ファイル")}
        </button>
        <button
          class:on={mode === "changes"}
          role="tab"
          aria-selected={mode === "changes"}
          title={tr("変更（Ctrl+Shift+G）")}
          onclick={() => onmode("changes")}
        >
          {tr("変更")}{#if current && current.dirty > 0}<span class="badge">{current.dirty}</span>{/if}
        </button>
      </div>
      <span class="spacer"></span>
      <button class="icon" class:busy={repo.fetching} title={fetchTitle()} onclick={() => repos.fetch(repo.id)}>
        ↻
      </button>
    {:else}
      <div class="modes" role="tablist">
        <button
          class:on={mode !== "files"}
          role="tab"
          aria-selected={mode !== "files"}
          onclick={() => onmode("worktree")}
        >
          {tr("フォルダ")}
        </button>
        <button
          class:on={mode === "files"}
          role="tab"
          aria-selected={mode === "files"}
          title={tr("ファイル（Ctrl+Shift+E）")}
          onclick={() => onmode("files")}
        >
          {tr("ファイル")}
        </button>
      </div>
      <span class="spacer"></span>
    {/if}
    <button class="icon" title={tr("左の一覧を隠す（Ctrl+Shift+B）")} onclick={onhide}>«</button>
  </header>
  {#if repo.error}<p class="error" title={repo.error}>{repo.error}</p>{/if}
  {#if repo.fetchError}<p class="error" title={repo.fetchError}>{tr("fetch に失敗:")} {repo.fetchError}</p>{/if}

  {#if mode === "files"}
    <FileTree
      distro={repos.distroName(repo.id)}
      root={repo.selected}
      gitDistro={isGit ? repo.distro : undefined}
      activePath={activeDoc?.kind === "file" ? activeDoc.path : null}
      onopen={(path, preview) => repos.openFile(path, null, preview)}
      oncopy={(text, what) => repos.copy(text, what)}
      onreveal={(path, select) => repos.reveal(repo.id, path, select)}
      onmenu={openMenu}
    />
  {:else if isGit && mode === "changes"}
    <ChangesList
      gitDistro={repo.distro}
      root={repo.selected}
      activePath={activeDoc?.kind === "diff" ? activeDoc.path : null}
      ondiff={(c, preview) => repos.openDiff(repo.selected, c, preview)}
      onopen={(path) => repos.openFile(path)}
      ondiscard={(c) => repos.discard(repo.id, repo.selected, c)}
      busy={!!repo.busy}
      {agentCli}
      {onagentcli}
      onreveal={(path) => repos.reveal(repo.id, path, true)}
      onask={(files) => repos.askToResolve(repo.id, repo.selected, files, agentCli)}
      onstash={current ? () => stash(current.path) : null}
      onpop={current && latestStash ? () => stashPop(current.path, latestStash) : null}
      popTitle={latestStash ? `${latestStash.subject}（${relativeTime(latestStash.time, now)}）` : ""}
      oncopy={(text, what) => repos.copy(text, what)}
      onmenu={openMenu}
    />
  {:else if isGit && mode === "branch"}
    <form class="filter" onsubmit={submitFilter}>
      <input
        bind:this={filterInput}
        bind:value={filter}
        onpaste={onPaste}
        onkeydown={(e) => e.key === "Escape" && (filter = "")}
        placeholder={tr("ブランチ名で絞り込み・Enter で切り替え")}
        spellcheck="false"
        autocomplete="off"
      />
      {#if filter}
        <button
          type="button"
          class="clear"
          title={tr("消す（Esc）")}
          aria-label={tr("入力を消す")}
          onclick={() => {
            filter = "";
            filterInput?.focus();
          }}
        >
          ×
        </button>
      {/if}
    </form>
    <ul>
      {#if !filter.trim()}
        {@render section("local", branches.length, localOpen, () => (localOpen = !localOpen), tr("手元のブランチ"))}
      {/if}
      {#each shownLocals as b (b.name)}
        {@const isCurrent = b.name === current?.branch}
        {@const elsewhere = b.worktree && b.worktree !== repo.selected ? b.worktree : null}
        {@const primary = isCurrent ? null : () => repos.switchBranch(repo.id, b.name)}
        {@const terms = b.worktree ? terminalsOf(b.worktree) : null}
        {@const inPane = !isCurrent && b.worktree != null && repos.isShown(repo.id, b.worktree)}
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
                ? tr("{0}（{1} で使用中。ダブルクリックでその worktree に移る）", b.name, elsewhere)
                : tr("{0}（ダブルクリックで切り替え）", b.name)}
            ondblclick={() => primary?.()}
            oncontextmenu={(e) => openMenu(e, branchMenu(b))}
            onkeydown={(e) => onItemKey(e, primary, () => branchMenu(b))}
          >
            <span class="row">
              {#if terms}<StatusMark status={terms.status} unread={terms.unread} />{/if}
              <span class="branch">{b.name}</span>
              {#if isCurrent}<span class="tag current">current</span>{/if}
              {#if elsewhere}<span class="tag" title={elsewhere}>wt: {baseName(elsewhere)}</span>{/if}
              {#if b.upstream}
                <span class="tag link" title={tr("{0} を追跡しています", b.upstream.name)}>
                  ⇄ {upstreamLabel(b.name, b.upstream.name)}
                </span>
              {:else if b.upstream_gone}
                <span class="tag" title={tr("追跡していた remote のブランチが消えています")}>gone</span>
              {:else}
                <span class="tag" title={tr("remote のブランチを追跡していません（push していない）")}>local only</span>
              {/if}
              <span class="spacer"></span>
              {#if isCurrent && current && current.dirty > 0}<span
                  class="dirty"
                  title={tr("未コミットの変更（untracked を含む）")}
                >
                  {tr("変更")}
                  {current.dirty}
                </span>{/if}
              {@render upstreamCounts(b.upstream)}
              {#if inPane}{@render paneDot()}{/if}
            </span>
            {#if b.commit}{@render commitLine(b.commit)}{/if}
          </div>
        </li>
      {:else}
        {#if !filter}<li class="none">{tr("ブランチがありません")}</li>{/if}
      {/each}

      {#if remoteMatches.length > 0}
        {@render section(
          "remote only",
          remoteMatches.length,
          remoteOpen,
          onRemoteHeader,
          tr("手元に対応するブランチがない remote のブランチ"),
          true,
        )}
        {#each shownRemotes as rb (rb.name)}
          {@const go = () => track(rb)}
          <li>
            <div
              class="item"
              role="button"
              tabindex="0"
              title={tr("{0}（ダブルクリックで追跡ブランチを作って切り替え）", rb.name)}
              ondblclick={go}
              oncontextmenu={(e) => openMenu(e, remoteMenu(rb))}
              onkeydown={(e) => onItemKey(e, go, () => remoteMenu(rb))}
            >
              <span class="row">
                <span class="branch remote"><span class="prefix">{rb.remote}/</span>{rb.branch}</span>
              </span>
              {#if rb.commit}{@render commitLine(rb.commit)}{/if}
            </div>
          </li>
        {/each}
        {#if shownRemotes.length > 0 && remotes.length < remoteMatches.length}
          <li>
            <button class="more" onclick={() => (showAllRemotes = true)}>
              {tr("さらに表示（残り {0}）", remoteMatches.length - remotes.length)}
            </button>
          </li>
        {/if}
      {/if}

      {#if filter.trim() && branches.length === 0 && remoteMatches.length === 0}
        <li class="none">
          {tr(
            "「{0}」に一致するブランチはありません。Enter で切り替えを試します（未取得なら fetch します）",
            filter.trim(),
          )}
        </li>
      {/if}
    </ul>
  {:else}
    <ul>
      {#each items as it (it.path)}
        {@const terms = terminalsOf(it.path)}
        {@const w = it.wt}
        {@const select = () => repos.selectWorktree(repo.id, it.path)}
        <li>
          <div
            class="item"
            class:selected={it.path === repo.selected}
            class:missing={it.missing || w?.prunable}
            role="button"
            tabindex="0"
            title={tr("{0}（ドラッグで区画に出す）", it.path)}
            onpointerdown={(e) => drag.start(e, { kind: "worktree", repoId: repo.id, path: it.path }, branchLabel(it))}
            onclick={select}
            oncontextmenu={(e) => openMenu(e, worktreeMenu(it))}
            onkeydown={(e) => onItemKey(e, select, () => worktreeMenu(it))}
          >
            <span class="row">
              <StatusMark status={terms.status} unread={terms.unread} />
              <span class="branch" class:detached={w?.detached}>{branchLabel(it)}</span>
              {#if w?.is_main}<span class="tag">main</span>{/if}
              {#if w?.locked}<span class="tag" title="locked">🔒</span>{/if}
              <span class="spacer"></span>
              {#if w && w.dirty > 0}<span class="dirty" title={tr("未コミットの変更（untracked を含む）")}>
                  {tr("変更")}
                  {w.dirty}
                </span>{/if}
              {@render upstreamCounts(w?.upstream ?? null)}
              {#if terms.running > 0}<span class="terms" title={tr("ターミナル {0} 個", terms.running)}>
                  &gt;_ {terms.running}
                </span>{/if}
              {#if it.path !== repo.selected && repos.isShown(repo.id, it.path)}{@render paneDot()}{/if}
            </span>
            {#if it.missing}
              <span class="sub">{tr("一覧から消えました（ターミナルは開いたまま）")}</span>
            {:else if w?.prunable}
              <span class="sub">{tr("作業ツリーが見つかりません")}</span>
            {:else if w?.commit}
              {@render commitLine(w.commit)}
            {:else if w}
              <span class="sub">{tr("コミットがありません")}</span>
            {:else}
              <span class="sub path">{it.path}</span>
            {/if}
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</aside>

{#if menu}
  <ContextMenu x={menu.x} y={menu.y} items={menu.items} onclose={() => (menu = null)} />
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
  /* 変更の数（VS Code のソース管理のバッジ） */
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
  .modes button.on {
    background: var(--panel);
    color: var(--text);
    box-shadow: 0 1px 2px var(--shadow);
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
  /* fetch 中（動かさずに色だけ変える） */
  .busy {
    color: var(--accent);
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
  ul {
    position: relative;
    flex: 1;
    margin: 0;
    padding: 0 6px;
    overflow-y: auto;
    list-style: none;
  }
  .none {
    padding: 8px;
    color: var(--muted);
    font-size: 12px;
  }
  .item {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: 6px 8px;
    border: 1px solid transparent;
    border-radius: 10px;
    cursor: pointer;
    /* ボタンとして押すものなので、ダブルクリックで文字を選ばない（名前は右クリックの「コピー」で取る） */
    user-select: none;
  }
  .item:hover:not(.selected) {
    background: var(--sidebar-hover);
  }
  .item:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  /* 選んでいる行は、地を一段明るくし、左端に水色の細い線を引く（枠で囲むより静かに見せる） */
  .item.selected {
    border-color: color-mix(in srgb, var(--border) 60%, transparent);
    background: var(--panel);
    box-shadow: inset 2px 0 0 var(--accent);
  }
  /* ほかの区画に出している印（中を塗らない水色の〇。状態の印と紛れないよう行の右端に置く） */
  .pane-dot {
    flex: none;
    width: 8px;
    height: 8px;
    border: 1.5px solid var(--accent);
    border-radius: 50%;
  }
  .item.missing .branch {
    text-decoration: line-through;
    opacity: 0.6;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .branch {
    overflow: hidden;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .branch.detached {
    color: var(--muted);
    font-weight: normal;
  }
  .tag {
    flex: none;
    padding: 0 5px;
    border-radius: 6px;
    background: var(--sidebar-hover);
    color: var(--muted);
    font-size: 11px;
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
  .dirty {
    flex: none;
    color: var(--warn);
    font-size: 11px;
  }
  .ahead,
  .behind {
    flex: none;
    font-family: var(--mono);
    font-size: 12px;
  }
  .ahead {
    color: var(--muted);
  }
  .behind {
    color: var(--accent);
    font-weight: 600;
  }
  .terms {
    flex: none;
    padding: 0 5px;
    border-radius: 9px;
    background: var(--sidebar-hover);
    color: var(--muted);
    font-family: var(--mono);
    font-size: 11px;
  }
  .sub {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    color: var(--muted);
    font-size: 12px;
  }
  .sub.path {
    display: block;
    font-family: var(--mono);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hash {
    flex: none;
    padding: 0 3px;
    border: none;
    border-radius: 5px;
    background: transparent;
    color: var(--muted);
    font-family: var(--mono);
    font-size: 12px;
  }
  .hash:hover {
    background: var(--sidebar-hover);
    color: var(--accent);
  }
  .subject {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .time {
    flex: none;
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
    line-height: 16px;
    background: var(--sidebar-hover);
    color: var(--muted);
    font-size: 11px;
    font-weight: normal;
  }
  .fold:hover .count {
    background: var(--panel);
  }
  .section::after {
    flex: 1;
    height: 1px;
    background: var(--border);
    content: "";
  }
  .count {
    font-family: var(--mono);
  }
  .branch.remote {
    font-weight: normal;
  }
  .prefix {
    color: var(--muted);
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
