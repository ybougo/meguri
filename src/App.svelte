<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { onMount } from "svelte";
  import { pickDirectory, wslHome, type WslHome } from "./lib/folders";
  import {
    Repos,
    baseName,
    currentWorktree,
    termLabel,
    type Repo,
    type TermGroup,
    type TermTab,
  } from "./lib/repos.svelte";
  import { gitKrakenAvailable } from "./lib/git";
  import { loadSettings, saveSettings, type SidebarMode } from "./lib/settings";
  import { matchShortcut } from "./lib/shortcuts";
  import Terminal from "./lib/Terminal.svelte";
  import Sidebar from "./lib/Sidebar.svelte";
  import StatusBar from "./lib/StatusBar.svelte";

  // 上段はリポジトリのタブ、左は worktree の一覧、右は選んだ worktree のターミナル（SPEC §4）
  const repos = new Repos();
  let home = $state<WslHome | null>(null);
  let error = $state("");
  /** 相対時刻の基準 */
  let now = $state(Date.now());
  let fetchIntervalMin = 5;
  /** 左の一覧の表示。既定はブランチ */
  let sidebarMode = $state<SidebarMode>("branch");
  /** 左の一覧を隠している（左端に細い帯だけ出す） */
  let sidebarHidden = $state(false);
  let loaded = false;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;

  /** 開いているリポジトリを保存する（連続した変更はまとめる） */
  function scheduleSave() {
    if (!loaded) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveSettings({
        ...repos.entries(),
        fetch_interval_min: fetchIntervalMin,
        sidebar_mode: sidebarMode,
        sidebar_hidden: sidebarHidden,
      }).catch((e) => (error = `設定を保存できません: ${e}`));
    }, 500);
  }
  repos.onchange = scheduleSave;

  onMount(() => {
    void (async () => {
      // 画面を読み込み直したときに、前の画面が開いたシェルが残らないようにする
      await invoke("pty_kill_all").catch(() => {});
      try {
        home = await wslHome();
        repos.defaultDistro = home.distro;
        void gitKrakenAvailable().then((v) => (repos.hasGitKraken = v));
      } catch (e) {
        error = String(e);
      }
      const settings = await loadSettings().catch(() => null);
      if (settings) {
        fetchIntervalMin = settings.fetch_interval_min;
        sidebarMode = settings.sidebar_mode === "worktree" ? "worktree" : "branch";
        sidebarHidden = settings.sidebar_hidden === true;
        await repos.restore(settings.repos, settings.active);
      } else {
        // 初めての起動はホームを開く
        await repos.open({ distro: null, path: "~" }).catch((e) => (error = String(e)));
      }
      loaded = true;
      scheduleSave();
      await repos.fetchDue(fetchIntervalMin);
    })();

    // 表示中のリポジトリは 10 秒ごとに取り直す（WSL のファイルは Windows 側から監視できない）
    const tick = setInterval(() => {
      now = Date.now();
      const r = repos.active;
      if (r && document.visibilityState === "visible") void repos.refresh(r.id);
    }, 10_000);
    const fetchTimer = setInterval(() => void repos.fetchDue(fetchIntervalMin), 60_000);
    const onFocus = () => {
      now = Date.now();
      const r = repos.active;
      if (r) void repos.refresh(r.id);
    };
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(tick);
      clearInterval(fetchTimer);
      window.removeEventListener("focus", onFocus);
    };
  });

  async function openFolder() {
    const current = repos.active;
    const distro = current?.distro ?? home?.distro ?? null;
    const path = current?.selected;
    const start = !path || path === "~" ? (home?.home ?? null) : path;
    try {
      const picked = await pickDirectory(distro, start);
      if (picked) {
        error = "";
        await repos.open(picked);
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  function closeTerminal(r: Repo, g: TermGroup, t: TermTab) {
    if (!t.exited && !confirm(`「${termLabel(t)}」を閉じますか？ 中で動いているプログラムも終了します。`)) return;
    repos.closeTerminal(r.id, g.path, t.id);
  }

  function closeRepo(r: Repo) {
    const running = r.groups.flatMap((g) => g.terms).filter((t) => !t.exited).length;
    if (running > 0 && !confirm(`「${baseName(r.path)}」のターミナル ${running} 個を閉じますか？`)) return;
    repos.closeRepo(r.id);
  }

  /** WebView の標準メニュー（戻る・再読み込みなど）は出さない。入力欄では切り取り・貼り付けに使うので残す */
  function onContextMenu(e: MouseEvent) {
    const el = e.target as HTMLElement | null;
    if (!el?.closest("input, textarea")) e.preventDefault();
  }

  function onKeydown(e: KeyboardEvent) {
    // 再読み込みすると画面の状態が消える（シェルは止める）ので、F5 / Ctrl+R は効かないようにする
    if (e.key === "F5" || (e.ctrlKey && !e.altKey && e.key.toLowerCase() === "r")) {
      e.preventDefault();
      return;
    }
    const action = matchShortcut(e);
    if (!action) return;
    e.preventDefault();
    const r = repos.active;
    const g = repos.activeGroup();
    switch (action) {
      case "newTerminal":
        if (r) repos.addTerminal(r.id, r.selected);
        break;
      case "closeTerminal": {
        const t = g?.terms.find((t) => t.id === g.activeTermId);
        if (r && g && t) closeTerminal(r, g, t);
        break;
      }
      case "nextTerminal":
        repos.cycleTerminal(1);
        break;
      case "prevTerminal":
        repos.cycleTerminal(-1);
        break;
      case "nextWorktree":
        repos.cycleWorktree(1);
        break;
      case "prevWorktree":
        repos.cycleWorktree(-1);
        break;
      case "openFolder":
        void openFolder();
        break;
      case "toggleSidebar":
        setSidebarHidden(!sidebarHidden);
        break;
    }
  }

  function setSidebarHidden(hidden: boolean) {
    sidebarHidden = hidden;
    scheduleSave();
  }

  /** 中クリックで閉じる */
  function onAuxClick(e: MouseEvent, close: () => void) {
    if (e.button === 1) {
      e.preventDefault();
      close();
    }
  }

  const activeRepo = $derived(repos.active);
  const activeGroup = $derived(activeRepo ? repos.group(activeRepo, activeRepo.selected) : undefined);
  /** 隠したときの帯に出すブランチ名 */
  const railLabel = $derived.by(() => {
    if (!activeRepo) return "";
    const w = currentWorktree(activeRepo);
    return w?.branch ?? (w?.head ? w.head.slice(0, 7) : baseName(activeRepo.selected));
  });
</script>

<svelte:window onkeydown={onKeydown} oncontextmenu={onContextMenu} />

<main>
  <nav class="tabs repo-tabs">
    {#each repos.list as r (r.id)}
      <div
        class="tab"
        class:active={r.id === repos.activeId}
        title={`${r.distro ?? home?.distro ?? ""}:${r.path}`}
        role="tab"
        tabindex="-1"
        aria-selected={r.id === repos.activeId}
        onclick={() => repos.select(r.id)}
        onkeydown={() => {}}
        onauxclick={(e) => onAuxClick(e, () => closeRepo(r))}
      >
        {#if r.groups.some((g) => g.terms.some((t) => t.unread))}<span class="dot" aria-label="新しい出力"></span>{/if}
        <span class="label">{baseName(r.path)}</span>
        {#if r.error || r.fetchError}<span class="warn" title={r.error || r.fetchError}>⚠</span>{/if}
        <button
          class="close"
          title="閉じる"
          onclick={(e) => {
            e.stopPropagation();
            closeRepo(r);
          }}
        >
          ×
        </button>
      </div>
    {/each}
    <button class="add" title="フォルダを開く（Ctrl+Shift+O）" onclick={openFolder}>+</button>
    {#if error}<span class="error" title={error}>{error}</span>{/if}
  </nav>

  <div class="body" class:no-repo={!activeRepo} class:rail={activeRepo && sidebarHidden}>
    {#if activeRepo && sidebarHidden}
      <button class="rail-bar" title="左の一覧を出す（Ctrl+Shift+B）" onclick={() => setSidebarHidden(false)}>
        <span class="rail-icon">»</span>
        <span class="rail-label">{railLabel}</span>
      </button>
    {:else if activeRepo}
      <Sidebar
        {repos}
        repo={activeRepo}
        mode={sidebarMode}
        onmode={(m) => {
          sidebarMode = m;
          scheduleSave();
        }}
        onhide={() => setSidebarHidden(true)}
        {now}
      />
    {/if}
    <section class="right">
      {#if activeRepo}
        <nav class="tabs term-tabs">
          {#each activeGroup?.terms ?? [] as t (t.id)}
            <div
              class="tab"
              class:active={t.id === activeGroup?.activeTermId}
              class:exited={t.exited}
              title={termLabel(t)}
              role="tab"
              tabindex="-1"
              aria-selected={t.id === activeGroup?.activeTermId}
              onclick={() => activeGroup && repos.selectTerminal(activeRepo.id, activeGroup.path, t.id)}
              onkeydown={() => {}}
              onauxclick={(e) => onAuxClick(e, () => activeGroup && closeTerminal(activeRepo, activeGroup, t))}
            >
              {#if t.unread}<span class="dot" aria-label="新しい出力"></span>{/if}
              <span class="label">{termLabel(t)}</span>
              <button
                class="close"
                title="閉じる（Ctrl+Shift+W）"
                onclick={(e) => {
                  e.stopPropagation();
                  if (activeGroup) closeTerminal(activeRepo, activeGroup, t);
                }}
              >
                ×
              </button>
            </div>
          {/each}
          <button
            class="add"
            title="ターミナルを追加（Ctrl+Shift+T）"
            onclick={() => repos.addTerminal(activeRepo.id, activeRepo.selected)}
          >
            +
          </button>
        </nav>
      {/if}
      <div class="screens">
        <!-- すべてのターミナルをここに置き、表示中のもの以外は隠す（裏でも動き続ける） -->
        {#each repos.list as r (r.id)}
          {#each r.groups as g (g.path)}
            {#each g.terms as t (t.id)}
              <Terminal
                cwd={g.path}
                distro={r.distro}
                active={r.id === repos.activeId && g.path === r.selected && t.id === g.activeTermId}
                ontitle={(title) => repos.setTitle(r.id, g.path, t.id, title)}
                onunread={() => repos.markUnread(r.id, g.path, t.id)}
                onexit={() => repos.markExited(r.id, g.path, t.id)}
              />
            {/each}
          {/each}
        {/each}
        {#if !activeRepo}
          <div class="empty"><button onclick={openFolder}>フォルダを開く</button></div>
        {:else if !activeGroup || activeGroup.terms.length === 0}
          <div class="empty">
            <button onclick={() => repos.addTerminal(activeRepo.id, activeRepo.selected)}>ターミナルを開く</button>
          </div>
        {/if}
      </div>
    </section>
  </div>
  <StatusBar {repos} repo={activeRepo} defaultDistro={home?.distro ?? null} {now} />
</main>

<style>
  main {
    display: grid;
    grid-template-rows: auto 1fr auto;
    height: 100%;
  }
  .body {
    display: grid;
    grid-template-columns: 300px 1fr;
    min-height: 0;
  }
  .body.no-repo {
    grid-template-columns: 1fr;
  }
  .body.rail {
    grid-template-columns: 26px 1fr;
  }
  .rail-bar {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    min-height: 0;
    padding: 8px 0;
    border: none;
    border-right: 1px solid var(--border);
    border-radius: 0;
    background: var(--sidebar);
    color: var(--muted);
    overflow: hidden;
  }
  .rail-bar:hover {
    background: var(--sidebar-hover);
    color: var(--text);
  }
  .rail-label {
    overflow: hidden;
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
    writing-mode: vertical-rl;
  }
  .right {
    display: grid;
    grid-template-rows: auto 1fr;
    min-width: 0;
    min-height: 0;
  }
  .no-repo .right {
    grid-template-rows: 1fr;
  }
  .screens {
    position: relative;
    min-height: 0;
    overflow: hidden;
    background: var(--term-bg);
  }
  .empty {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    background: var(--bg);
  }

  /*
   * タブ列。下の境界線は内側の影で描き、選択中のタブの背景で隠す。
   * 境界線に重ねるために負の margin を使うと、横スクロール用の overflow で縦にもスクロールできてしまう
   */
  .tabs {
    display: flex;
    align-items: stretch;
    gap: 2px;
    min-width: 0;
    padding: 4px 6px 0;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: thin;
    box-shadow: inset 0 -1px 0 var(--border);
  }
  .repo-tabs {
    background: var(--panel-2);
  }
  .term-tabs {
    background: var(--panel);
  }
  .tab {
    display: flex;
    flex: 0 1 auto;
    align-items: center;
    gap: 6px;
    min-width: 0;
    max-width: 240px;
    padding: 3px 4px 3px 10px;
    border: 1px solid transparent;
    border-bottom: none;
    border-radius: 6px 6px 0 0;
    color: var(--muted);
    cursor: pointer;
    user-select: none;
  }
  .tab:hover {
    color: var(--text);
  }
  .tab.active {
    border-color: var(--border);
    background: var(--panel);
    color: var(--text);
  }
  .term-tabs .tab.active {
    background: var(--bg);
  }
  .tab.exited .label {
    text-decoration: line-through;
    opacity: 0.6;
  }
  .label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--accent);
  }
  .warn {
    flex: none;
    color: #e8890c;
    font-size: 12px;
  }
  .close {
    flex: none;
    padding: 0 5px;
    border: none;
    background: transparent;
    color: var(--muted);
    line-height: 1.4;
    visibility: hidden;
  }
  .tab:hover .close,
  .tab.active .close {
    visibility: visible;
  }
  .close:hover {
    background: var(--panel-2);
    color: var(--text);
  }
  .add {
    align-self: center;
    margin-left: 4px;
    padding: 0 8px;
    border: none;
    background: transparent;
    color: var(--muted);
    font-size: 16px;
  }
  .add:hover {
    color: var(--text);
  }
  .error {
    align-self: center;
    margin-left: auto;
    overflow: hidden;
    color: #e03131;
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
