<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import { onMount, tick } from "svelte";
  import { StartupTimer } from "$lib/ipc/startup";
  import { pickDirectory, pinDefaultDistro, wslHome, type WslHome } from "$lib/ipc/folders";
  import { gitKrakenAvailable } from "$lib/ipc/git";
  import { openUrl as openInBrowser } from "$lib/ipc/browser";
  import { realPath } from "$lib/ipc/files";
  import { killAllPtys } from "$lib/ipc/pty";
  import { onBeforeClose } from "$lib/ipc/window";
  import { onFileDrop, type FileDrop } from "$lib/ipc/drop";
  import type { Rect } from "$lib/state/drag.svelte";
  import { statusLabel } from "$lib/domain/agentStatus";
  import { menuPosition, type MenuItem } from "$lib/domain/menu";
  import { joinPath } from "$lib/domain/paths";
  import { matchShortcut, type Shortcut } from "$lib/domain/shortcuts";
  import { presetCommandFinder, settingsBackend, workspaceBackend } from "$lib/app/backends";
  import { Repos, baseName, worktreeLabel, type Pane, type Repo } from "$lib/state/repos.svelte";
  import { Workspaces } from "$lib/state/workspaces.svelte";
  import { Preferences, SIDEBAR_MIN } from "$lib/state/preferences.svelte";
  import { PaneGeometry } from "$lib/state/paneGeometry.svelte";
  import { PresetCommandCache } from "$lib/state/presetCommands";
  import { presetMenuItems } from "$lib/state/presetMenu";
  import { tabMenuItems, type PaneTab } from "$lib/state/tabMenu";
  import { paneMenuItems } from "$lib/state/paneMenu";
  import { paletteCommands } from "$lib/state/commandPalette";
  import { closeDoc, closeTerminal, confirmQuit } from "$lib/state/closing";
  import { unsavedChecker } from "$lib/state/searchReplace";
  import { confirmRequest } from "$lib/state/confirm.svelte";
  import { drag } from "$lib/state/drag.svelte";
  import QuickOpen from "$lib/components/document/QuickOpen.svelte";
  import ConfirmDialog from "$lib/components/common/ConfirmDialog.svelte";
  import ContextMenu from "$lib/components/common/ContextMenu.svelte";
  import LayoutView from "$lib/components/layout/LayoutView.svelte";
  import PaneView from "$lib/components/layout/PaneView.svelte";
  import RepoTabs from "$lib/components/layout/RepoTabs.svelte";
  import Screens from "$lib/components/layout/Screens.svelte";
  import StatusBar from "$lib/components/layout/StatusBar.svelte";
  import TerminalSwitcher from "$lib/components/layout/TerminalSwitcher.svelte";
  import CommandPalette from "$lib/components/layout/CommandPalette.svelte";
  import SettingsDialog from "$lib/components/layout/SettingsDialog.svelte";
  import Sidebar from "$lib/components/sidebar/Sidebar.svelte";
  import SidebarResize from "$lib/components/sidebar/SidebarResize.svelte";
  import TerminalPresets from "$lib/components/terminal/TerminalPresets.svelte";

  // 上段はワークスペースとリポジトリのタブ、左は worktree の一覧、右は区画に分けたターミナル。
  // 画面に出すのは今のワークスペースの Repos（裏のワークスペースのターミナルは Screens に置いたまま隠す）
  const workspaces = new Workspaces(() => new Repos(workspaceBackend));
  const repos = $derived(workspaces.current);
  let home = $state<WslHome | null>(null);
  let error = $state("");
  const prefs = new Preferences(workspaces, settingsBackend, (message) => (error = message));
  workspaces.onchange = () => prefs.scheduleSave();
  const geometry = new PaneGeometry();
  drag.paneAt = (x, y) => geometry.paneAt(x, y);
  drag.ondrop = (paneId, zone, source) => repos.drop(paneId, zone, source);
  drag.zoneFor = (paneId, zone, source) => repos.dropZone(paneId, zone, source);
  // 最大化して隠した区画（画面にない）は、元の並びでの場所に枠を出す（落とすと最大化をやめて元の並びに戻る）
  drag.paneRect = (paneId) => {
    const shown = geometry.paneRect(paneId);
    if (shown) return shown;
    const area = geometry.area();
    const r = repos.paneRects().get(paneId);
    return r && area ? { x: area.x + r.x, y: area.y + r.y, w: r.w, h: r.h } : null;
  };
  workspaces.areaSize = () => geometry.area();
  drag.previewRect = (paneId, zone, source, hovered) => {
    const area = geometry.area();
    // 区画ごと動かすときは元の場所から外した後の場所に、最大化しているときは（落とすと元の並びに戻るので）元の並びで
    // 足した後の場所に出す
    const r =
      zone === "center"
        ? null
        : source.kind === "pane"
          ? repos.previewPaneMove(source.paneId, paneId, zone)
          : source.kind === "term"
            ? repos.previewTermDrop(source.termId, hovered, paneId, zone)
            : repos.maximized !== null
              ? repos.previewInsert(paneId, zone)
              : null;
    return r && area ? { x: area.x + r.x, y: area.y + r.y, w: r.w, h: r.h } : null;
  };

  /** 相対時刻の基準 */
  let now = $state(Date.now());
  let windowWidth = $state(window.innerWidth);
  const sidebarMax = $derived(Math.max(SIDEBAR_MIN, windowWidth - 165));
  const visibleSidebarWidth = $derived(Math.min(prefs.sidebarWidth, sidebarMax));
  const activeRepo = $derived(repos.active);
  /** 隠したときの帯に出すブランチ名 */
  const railLabel = $derived(activeRepo ? worktreeLabel(activeRepo, activeRepo.selected) : "");

  onMount(() => {
    const startup = new StartupTimer();
    startup.mark("mounted");
    void (async () => {
      // 画面を読み込み直したときに、前の画面が開いたシェルが残らないようにする
      await killAllPtys().catch(() => {});
      const defaults = wslHome()
        .then((h) => {
          home = h;
          // 既定のものを指す呼び出しは、ここで分かった名前で呼ぶ（途中で WSL の既定を切り替えても、指す先を変えない）
          pinDefaultDistro(h.distro);
          workspaces.setDefaults(h.distro, h.home);
          startup.mark("defaults");
          void gitKrakenAvailable().then((v) => workspaces.setGitKraken(v));
        })
        .catch((e) => (error = String(e)));
      const settings = await prefs.load(defaults);
      startup.mark("settings");
      if (settings) {
        try {
          await workspaces.restore(settings);
        } catch (e) {
          // 開き直せなくても起動は続ける（キー操作や新しく開くことはできる）。保存はしない
          prefs.blockSaving(tr("前回の画面を開き直せないので、このあいだの変更は保存しません: {0}", e));
        }
      } else {
        // 初めての起動（と設定を読めなかったとき）はホームを開く。git のリポジトリでなければ開いたパスをそのまま使い、
        // ファイルの一覧は絶対パスしか読めないので、分かっていればホームの絶対パスで開く
        await defaults;
        await repos.open({ distro: null, path: home?.home ?? "~" }).catch((e) => (error = String(e)));
      }
      prefs.markLoaded();
      await tick();
      startup.mark("shown");
      await Promise.all([defaults, workspaces.current.restoredStatus.then(() => startup.mark("statuses"))]);
      startup.report();
      await workspaces.fetchDue(() => prefs.fetchIntervalMin);
    })();

    // 区画に出しているリポジトリは 10 秒ごとに取り直す（WSL のファイルは Windows 側から監視できない）
    const ticker = setInterval(() => {
      now = Date.now();
      if (document.visibilityState !== "visible") return;
      for (const id of new Set(repos.panes.map((p) => p.repoId))) void repos.refresh(id);
    }, 10_000);
    // 自動 fetch は、裏のワークスペースで開いているリポジトリも対象にする（上流との差を古いままにしないように）
    const fetchTimer = setInterval(() => void workspaces.fetchDue(() => prefs.fetchIntervalMin), 60_000);
    const onFocus = () => {
      now = Date.now();
      const r = repos.active;
      if (r) void repos.refresh(r.id);
    };
    window.addEventListener("focus", onFocus);
    // 閉じる直前の変更（まとめて保存するために待っている分）も保存する
    const stopBeforeClose = onBeforeClose(
      () => confirmQuit(workspaces),
      async () => void (await Promise.all([prefs.flushSave(), workspaces.flushChiefs()])),
    );
    const stopFileDrop = onFileDrop(receiveFileDrop);
    return () => {
      void stopBeforeClose.then((stop) => stop());
      void stopFileDrop.then((stop) => stop());
      clearInterval(ticker);
      clearInterval(fetchTimer);
      window.removeEventListener("focus", onFocus);
    };
  });

  // 依頼と担当が変わるたびに、開き直しても続けられるように記録を残す
  $effect(() => {
    for (const w of workspaces.opened) w.repos.saveChief();
  });

  let rightEl = $state<HTMLElement>();
  $effect(() => {
    if (rightEl) return geometry.observeRoot(rightEl);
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

  /** ターミナルのリンクを既定のブラウザで開く。http・https 以外は開かずにコピーする */
  async function openUrl(uri: string) {
    if (!/^https?:\/\//i.test(uri)) {
      await repos.copy(uri, tr("http・https 以外のリンクは開かないので、リンク"));
      return;
    }
    try {
      await openInBrowser(uri);
    } catch (e) {
      repos.notifyError(tr("ブラウザで開けません"), e);
    }
  }

  /**
   * ダイアログ（確認・起動プリセット・worktree の作成・ファイルやターミナルを指定する一覧など）を開いている。その間は
   * アプリのキー操作とファイルのドロップを止める（後ろのターミナルに入力が届かないように）
   */
  function dialogOpen(): boolean {
    return !!(presetEditor || confirmRequest() || document.querySelector("dialog[open]"));
  }

  /** エクスプローラーからファイルを落とそうとしている区画（ターミナルを出しているもの）の位置 */
  let fileDropRect = $state<Rect | null>(null);

  /**
   * エクスプローラーからファイルを落とす操作。ターミナルを出している区画の上でだけ受け、そのターミナルの入力欄に
   * WSL のパスを貼る（区画やタブのドラッグはポインターのイベントで作っているので、取り合わない）
   */
  function receiveFileDrop(d: FileDrop) {
    if (d.kind === "leave") {
      fileDropRect = null;
      return;
    }
    // ダイアログ（確認・ファイルを指定する一覧など）の間は、後ろのターミナルに貼らない（パスを直す間に開いたときも）
    const hit = dialogOpen() ? null : geometry.paneAt(d.x, d.y);
    const target = hit && repos.shownTerminal(hit.paneId) ? hit : null;
    fileDropRect = d.kind === "over" && target ? target.rect : null;
    if (d.kind === "drop" && target) void repos.dropFiles(target.paneId, d.paths, () => !dialogOpen());
  }

  /** 開いているどれかのワークスペースで、保存していない変更のあるファイルか（全文検索の置換で飛ばす） */
  const unsavedFile = unsavedChecker((distro) => workspaces.unsavedPaths(distro), realPath);

  /** 全文検索の入力欄にフォーカスを移す（Ctrl+Shift+F のたびに増やす） */
  let searchFocus = $state(0);

  /** ファイルを指定して開く（Ctrl+P・Ctrl+Shift+P） */
  let quickOpen = $state(false);
  /** ターミナルを指定して移る（Ctrl+Shift+L） */
  let terminalSwitcher = $state(false);
  /** コマンドの一覧（Ctrl+Shift+P） */
  let commandPalette = $state(false);
  /** 設定の画面 */
  let settingsOpen = $state(false);

  /** コマンドの一覧の中身（開いたときと、選んだものを動かす直前に作る） */
  function commands() {
    const repo = repos.active;
    return paletteCommands({
      workspaces,
      repos,
      runShortcut,
      branch: repo
        ? {
            repos,
            repo,
            now,
            agentCli: prefs.agentCli,
            onagentcli: (cli) => prefs.setAgentCli(cli),
            countRunning: (path) => workspaces.runningTerminals(repo, path, repos),
          }
        : null,
      onsettings: () => prefs.scheduleSave(true),
      opensettings: () => (settingsOpen = true),
      showChief:
        repo?.status?.kind === "repo"
          ? () => {
              prefs.setSidebarMode("chief");
            }
          : undefined,
    });
  }
  /** 起動プリセットを編集しているリポジトリ */
  let presetEditor = $state<Repo | null>(null);

  const presetCommands = new PresetCommandCache(presetCommandFinder);
  $effect(() => {
    if (!prefs.loaded) return;
    const pane = repos.focusedPane;
    const repo = pane && repos.find(pane.repoId);
    if (pane && repo) void presetCommands.check(repo.distro, pane.path);
  });

  /** 開いているメニュー（対応待ちの一覧・起動メニュー・タブの右クリック） */
  let panelMenu = $state<
    | { kind: "blocked"; anchor: HTMLElement; x: number; y: number }
    | { kind: "presets"; paneId: number; anchor: HTMLElement; x: number; y: number; items: MenuItem[] }
    | { kind: "tab"; anchor?: undefined; x: number; y: number; items: MenuItem[] }
    | null
  >(null);
  const blockedTerminals = $derived(workspaces.blockedTerminals);
  const menuItems = $derived.by(() => {
    if (!panelMenu) return [];
    if (panelMenu.kind !== "blocked") return panelMenu.items;
    return blockedTerminals.map((blocked) => ({
      label: workspaces.terminalLabel(blocked),
      hint: blocked.term.status ? statusLabel(blocked.term.status) : undefined,
      action: () => workspaces.jumpToBlockedTerminal(blocked),
    }));
  });
  $effect(() => {
    if (panelMenu?.kind === "blocked" && blockedTerminals.length === 0) panelMenu = null;
  });

  function toggleBlockedMenu(anchor: HTMLElement) {
    const rect = anchor.getBoundingClientRect();
    panelMenu = panelMenu?.kind === "blocked" ? null : { kind: "blocked", anchor, x: rect.left, y: rect.top - 4 };
  }

  function openPaneMenu(e: MouseEvent, p: Pane) {
    e.preventDefault();
    panelMenu = { kind: "tab", ...menuPosition(e), items: paneMenuItems(repos, p) };
  }

  function openTabMenu(e: MouseEvent, p: Pane, tab: PaneTab) {
    e.preventDefault();
    panelMenu = { kind: "tab", ...menuPosition(e), items: tabMenuItems(repos, p, tab) };
  }

  /** 区画の起動メニューを開く・閉じる。標準の CLI が WSL 側にあるかは、確認が終わったら出し直す */
  async function togglePresetMenu(anchor: HTMLElement, pane: Pane) {
    if (panelMenu?.anchor === anchor) {
      panelMenu = null;
      return;
    }
    const repo = repos.find(pane.repoId);
    if (!repo) return;
    const { id, path } = pane;
    const checked = presetCommands.check(repo.distro, path);
    const items = (available: string[] | null | undefined) =>
      presetMenuItems({
        available,
        checked,
        custom: prefs.presetsFor(repo),
        launch: (preset) => {
          // 選ぶまでの間に区画の worktree が変わっていたら開かない
          const current = repos.pane(id);
          if (current?.repoId !== repo.id || current.path !== path) return;
          repos.addTerminal(id, preset?.command, preset?.name);
          repos.focusPane(id);
        },
        onunavailable: (message) => repos.notify(message, true),
        onedit: () => (presetEditor = repo),
      });
    const rect = anchor.getBoundingClientRect();
    panelMenu = {
      kind: "presets",
      paneId: id,
      anchor,
      x: rect.left,
      y: rect.bottom + 4,
      items: items(presetCommands.known(repo.distro, path)),
    };
    const opened = panelMenu;
    const available = await checked;
    if (panelMenu === opened) opened.items = items(available);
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
    // ダイアログ（確認・起動プリセット・worktree の作成など）を開いている間は、アプリのキー操作を止める
    // （後ろのターミナルを閉じたり、左の一覧ごとダイアログを消して入力を失ったりしないように）
    const action = matchShortcut(e);
    if (dialogOpen()) {
      // Ctrl+P は WebView の印刷にもなるので、ダイアログ（ファイル・ターミナルを指定する一覧など）の間も止める。
      // ほかのキーは入力欄の既定の動き（Ctrl+Shift+← で単語を選ぶなど）に任せる
      if (action === "quickOpen" || action === "commandPalette") e.preventDefault();
      return;
    }
    if (!action) return;
    e.preventDefault();
    runShortcut(action);
  }

  /** キー操作の中身（コマンドの一覧からも動かす） */
  function runShortcut(action: Shortcut) {
    panelMenu = null;
    const pane = repos.focusedPane;
    switch (action) {
      case "newTerminal":
        if (pane) repos.addTerminal(pane.id);
        break;
      case "closeTerminal": {
        const doc = repos.activeDoc(pane);
        const t = pane && repos.termsIn(pane).find((t) => t.id === pane.activeTermId);
        if (doc) void closeDoc(repos, doc);
        else if (t) void closeTerminal(repos, t);
        break;
      }
      case "quickOpen":
        if (pane) quickOpen = true;
        break;
      case "commandPalette":
        // 設定を読み込む前は開かない（ワークスペースの作成・切り替えなどが、開き直す前の状態に効いてしまうため）
        if (prefs.loaded) commandPalette = true;
        break;
      case "terminalSwitcher":
        terminalSwitcher = true;
        break;
      case "showFiles":
        prefs.setSidebarMode("files");
        break;
      case "showChanges":
        prefs.setSidebarMode("changes");
        break;
      case "showSearch":
        prefs.setSidebarMode("search");
        searchFocus++;
        break;
      case "splitRight":
        if (pane) repos.splitPane(pane.id, "right");
        break;
      case "toggleMaximize":
        repos.toggleMaximize();
        break;
      case "equalizePanes":
        repos.equalizePanes();
        break;
      case "nextPane":
        repos.cyclePane(1);
        break;
      case "prevPane":
        repos.cyclePane(-1);
        break;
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
      case "nextBlockedTerminal":
        workspaces.nextBlockedTerminal();
        break;
      case "openFolder":
        void openFolder();
        break;
      case "toggleSidebar":
        prefs.setSidebarHidden(!prefs.sidebarHidden);
        break;
    }
  }
</script>

<svelte:window bind:innerWidth={windowWidth} onkeydown={onKeydown} oncontextmenu={onContextMenu} />

<main>
  <RepoTabs
    {workspaces}
    {repos}
    {prefs}
    defaultDistro={home?.distro ?? null}
    {error}
    onopenfolder={openFolder}
    onsettings={() => (settingsOpen = true)}
  />

  <div
    class="body"
    class:no-repo={!activeRepo}
    class:rail={activeRepo && prefs.sidebarHidden}
    style:--sidebar-width="{visibleSidebarWidth}px"
  >
    {#if activeRepo && prefs.sidebarHidden}
      <button
        class="rail-bar"
        title={tr("左の一覧を出す（Ctrl+Shift+B）")}
        onclick={() => prefs.setSidebarHidden(false)}
      >
        <span class="rail-icon">»</span>
        <span class="rail-label">{railLabel}</span>
      </button>
    {:else if activeRepo}
      <Sidebar
        {repos}
        repo={activeRepo}
        mode={prefs.sidebarMode}
        onmode={(mode) => prefs.setSidebarMode(mode)}
        onhide={() => prefs.setSidebarHidden(true)}
        agentCli={prefs.agentCli}
        onagentcli={(cli) => prefs.setAgentCli(cli)}
        {searchFocus}
        {unsavedFile}
        countRunning={(repo, path) => workspaces.runningTerminals(repo, path, repos)}
        onopenurl={openUrl}
        {now}
      />
      <SidebarResize
        width={visibleSidebarWidth}
        min={SIDEBAR_MIN}
        max={sidebarMax}
        onresize={(width) => (prefs.sidebarWidth = width)}
        onresized={() => prefs.scheduleSave(true)}
      />
    {/if}
    <section class="right" bind:this={rightEl}>
      {#if repos.layout}
        <!-- 最大化しているときは、その区画だけを出す（ほかの区画のターミナルは止めずに隠す） -->
        <LayoutView
          node={repos.maximized !== null ? { kind: "pane", id: repos.maximized } : repos.layout}
          pane={paneView}
          onresized={() => prefs.scheduleSave()}
        />
      {:else}
        <div class="empty"><button onclick={openFolder}>{tr("フォルダを開く")}</button></div>
      {/if}
      {#each workspaces.opened as ws (ws.id)}
        <Screens repos={ws.repos} {prefs} {geometry} onopenurl={openUrl} />
      {/each}
    </section>
  </div>
  <StatusBar
    {repos}
    repo={activeRepo}
    defaultDistro={home?.distro ?? null}
    {now}
    blockedCount={blockedTerminals.length}
    blockedMenuOpen={panelMenu?.kind === "blocked"}
    onblocked={toggleBlockedMenu}
  />
  {#if panelMenu && menuItems.length > 0}
    {#key panelMenu?.anchor}
      <ContextMenu
        x={panelMenu?.x ?? 0}
        y={panelMenu?.y ?? 0}
        anchor={panelMenu?.anchor}
        above={panelMenu?.kind === "blocked"}
        items={menuItems}
        onclose={() => (panelMenu = null)}
      />
    {/key}
  {/if}
  <ConfirmDialog />
  {#if presetEditor}
    {@const repo = presetEditor}
    <TerminalPresets
      repoName={baseName(repo.path)}
      repoPath={repo.path}
      presets={prefs.presetsFor(repo)}
      onsave={(presets) => prefs.savePresets(repo, presets)}
      onclose={() => (presetEditor = null)}
    />
  {/if}
  {#if quickOpen && repos.focusedPane}
    {@const fp = repos.focusedPane}
    <QuickOpen
      gitDistro={repos.find(fp.repoId)?.distro ?? null}
      root={fp.path}
      gitMissing={repos.find(fp.repoId)?.status?.kind === "git_missing"}
      onpick={(path, line) => {
        quickOpen = false;
        repos.openFile(path.startsWith("/") ? path : joinPath(fp.path, path), line, false, fp.repoId);
      }}
      onclose={() => (quickOpen = false)}
    />
  {/if}
  {#if terminalSwitcher}
    <TerminalSwitcher {workspaces} onclose={() => (terminalSwitcher = false)} />
  {/if}
  {#if commandPalette}
    <CommandPalette {commands} onclose={() => (commandPalette = false)} />
  {/if}
  {#if settingsOpen}
    <SettingsDialog {prefs} onclose={() => (settingsOpen = false)} />
  {/if}
  {#if fileDropRect}
    <div
      class="drop-zone"
      style:left="{fileDropRect.x}px"
      style:top="{fileDropRect.y}px"
      style:width="{fileDropRect.w}px"
      style:height="{fileDropRect.h}px"
    ></div>
  {/if}
  {#if drag.source}
    {#if drag.reorder}
      <div
        class="reorder-mark"
        style:left="{drag.reorder.rect.x}px"
        style:top="{drag.reorder.rect.y}px"
        style:height="{drag.reorder.rect.h}px"
      ></div>
    {/if}
    {#if drag.target}
      <div
        class="drop-zone"
        class:swap={drag.source.kind === "pane" && drag.target.zone === "center"}
        style:left="{drag.target.rect.x}px"
        style:top="{drag.target.rect.y}px"
        style:width="{drag.target.rect.w}px"
        style:height="{drag.target.rect.h}px"
      ></div>
    {/if}
    <div class="drag-ghost" style:left="{drag.x + 14}px" style:top="{drag.y + 10}px">{drag.label}</div>
  {/if}
</main>

{#snippet paneView(id: number)}
  <PaneView
    {repos}
    {geometry}
    paneId={id}
    defaultDistro={home?.distro ?? null}
    presetsOpen={panelMenu?.kind === "presets" && panelMenu.paneId === id}
    onpresets={(anchor, pane) => void togglePresetMenu(anchor, pane)}
    ontabmenu={openTabMenu}
    onpanemenu={openPaneMenu}
    onquickopen={() => (quickOpen = true)}
  />
{/snippet}

<style>
  main {
    display: grid;
    grid-template-rows: auto 1fr auto;
    height: 100%;
  }
  .body {
    display: grid;
    grid-template-columns: var(--sidebar-width) 5px minmax(0, 1fr);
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
  /* 区画を角の丸いカードとして並べるので、周りに少し余白を取る */
  .right {
    position: relative;
    display: flex;
    min-width: 0;
    min-height: 0;
    padding: 6px;
    overflow: hidden;
    background: var(--bg);
  }
  .empty {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    background: var(--bg);
  }
  /* ドラッグ中: 落とすと区画が入る場所と、ドラッグしているものの名前 */
  .drop-zone {
    position: fixed;
    z-index: 50;
    border: 2px solid var(--accent);
    border-radius: 6px;
    background: color-mix(in srgb, var(--accent) 22%, transparent);
    pointer-events: none;
  }
  /* 区画どうしを入れ替える（区画を真ん中に落とす）ときは、分けるときと見分けられる色にする */
  .drop-zone.swap {
    border-style: dashed;
    border-color: var(--warn);
    background: color-mix(in srgb, var(--warn) 18%, transparent);
  }
  /* タブを並べ替えるときに入る位置 */
  .reorder-mark {
    position: fixed;
    z-index: 51;
    width: 2px;
    border-radius: 1px;
    background: var(--accent);
    pointer-events: none;
  }
  .drag-ghost {
    position: fixed;
    z-index: 51;
    max-width: 260px;
    padding: 2px 10px;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--panel);
    box-shadow: 0 4px 14px var(--shadow);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
    pointer-events: none;
  }
</style>
