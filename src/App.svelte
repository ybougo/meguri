<script lang="ts">
  import { getLanguage, setLanguage, tr } from "./lib/i18n.svelte";
  import { getTheme, setTheme, THEMES, type Theme } from "./lib/theme.svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { onMount } from "svelte";
  import { pickDirectory, wslHome, type WslHome } from "./lib/folders";
  import {
    Repos,
    baseName,
    termLabel,
    termsMark,
    worktreeLabel,
    type DocTab,
    type Pane,
    type Repo,
    type TermTab,
  } from "./lib/repos.svelte";
  import { drag, type Rect } from "./lib/drag.svelte";
  import LayoutView from "./lib/LayoutView.svelte";
  import FileView from "./lib/FileView.svelte";
  import DiffView, { setDiffMode } from "./lib/DiffView.svelte";
  import QuickOpen from "./lib/QuickOpen.svelte";
  import FileIcon from "./lib/FileIcon.svelte";
  import { gitChanges, joinPath, relPath, type HeadRef } from "./lib/files";
  import { gitKrakenAvailable } from "./lib/git";
  import {
    isTerminalCommand,
    loadSettings,
    saveSettings,
    type DiffMode,
    type RepoTerminalPresets,
    type SidebarMode,
    type TerminalPreset,
  } from "./lib/settings";
  import { matchShortcut } from "./lib/shortcuts";
  import ConfirmDialog from "./lib/ConfirmDialog.svelte";
  import { askConfirm, confirmRequest } from "./lib/confirm.svelte";
  import { PresetCommandCache } from "./lib/pty";
  import { AGENT_CLIS, AGENT_NAMES, agentCommand, type AgentCli, type AgentTargets } from "./lib/agent";
  import { statusLabel } from "./lib/agentStatus";
  import ContextMenu from "./lib/ContextMenu.svelte";
  import { menuPosition, type MenuItem } from "./lib/menu";
  import PaneSlot from "./lib/PaneSlot.svelte";
  import Terminal from "./lib/Terminal.svelte";
  import TerminalPresets from "./lib/TerminalPresets.svelte";
  import Sidebar from "./lib/Sidebar.svelte";
  import SidebarResize from "./lib/SidebarResize.svelte";
  import StatusBar from "./lib/StatusBar.svelte";
  import StatusMark from "./lib/StatusMark.svelte";

  // 上段はリポジトリのタブ、左は worktree の一覧、右は区画に分けたターミナル
  const repos = new Repos();
  let home = $state<WslHome | null>(null);
  let error = $state("");
  /** 相対時刻の基準 */
  let now = $state(Date.now());
  let fetchIntervalMin = 5;
  let sidebarMode = $state<SidebarMode>("branch");
  /** 左の一覧を隠している（左端に細い帯だけ出す） */
  let sidebarHidden = $state(false);
  const sidebarMin = 180;
  let sidebarWidth = $state(300);
  let windowWidth = $state(window.innerWidth);
  const sidebarMax = $derived(Math.max(sidebarMin, windowWidth - 165));
  const visibleSidebarWidth = $derived(Math.min(sidebarWidth, sidebarMax));
  /** 差分の表示の形（新しく開く差分に使う） */
  let diffMode: DiffMode = "split";
  /** エージェントに頼むときに起動する CLI（最後に選んだもの） */
  let agentCli = $state<AgentCli>("claude");
  let terminalPresets = $state<RepoTerminalPresets[]>([]);
  let loaded = $state(false);
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let saving = Promise.resolve();

  const THEME_ICONS: Record<Theme, string> = { system: "◐", light: "☀", dark: "☾" };
  function themeLabel(t: Theme): string {
    return t === "system" ? tr("OS に合わせる") : t === "light" ? tr("ライト") : tr("ダーク");
  }

  /** 開いているリポジトリを保存する（連続した変更はまとめる） */
  function scheduleSave(immediate = false) {
    if (!loaded) return;
    clearTimeout(saveTimer);
    const save = () => {
      saving = saving
        .then(() =>
          saveSettings({
            ...repos.entries(),
            language: getLanguage(),
            theme: getTheme(),
            fetch_interval_min: fetchIntervalMin,
            sidebar_mode: sidebarMode,
            sidebar_hidden: sidebarHidden,
            sidebar_width: sidebarWidth,
            diff_mode: diffMode,
            agent_cli: agentCli,
            terminal_presets: terminalPresets,
          }),
        )
        .catch((e) => {
          error = tr("設定を保存できません: {0}", e);
        });
    };
    if (immediate) save();
    else saveTimer = setTimeout(save, 500);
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
        setLanguage(settings.language);
        setTheme(settings.theme);
        fetchIntervalMin = settings.fetch_interval_min;
        sidebarMode = (["worktree", "files", "changes"] as const).find((m) => m === settings.sidebar_mode) ?? "branch";
        sidebarHidden = settings.sidebar_hidden === true;
        sidebarWidth = Math.max(sidebarMin, settings.sidebar_width ?? 300);
        diffMode = settings.diff_mode === "unified" ? "unified" : "split";
        setDiffMode(diffMode);
        agentCli = AGENT_CLIS.find((c) => c === settings.agent_cli) ?? "claude";
        terminalPresets = settings.terminal_presets ?? [];
        await repos.restore(settings.repos, settings.active, settings.layout ?? null);
      } else {
        // 初めての起動はホームを開く
        await repos.open({ distro: null, path: "~" }).catch((e) => (error = String(e)));
      }
      loaded = true;
      scheduleSave();
      await repos.fetchDue(fetchIntervalMin);
    })();

    // 区画に出しているリポジトリは 10 秒ごとに取り直す（WSL のファイルは Windows 側から監視できない）
    const tick = setInterval(() => {
      now = Date.now();
      if (document.visibilityState !== "visible") return;
      for (const id of new Set(repos.panes.map((p) => p.repoId))) void repos.refresh(id);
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

  /** ターミナルのリンクを既定のブラウザで開く。http・https 以外は開かずにコピーする */
  async function openUrl(uri: string) {
    if (!/^https?:\/\//i.test(uri)) {
      await repos.copy(uri, tr("http・https 以外のリンクは開かないので、リンク"));
      return;
    }
    try {
      await invoke("open_url", { url: uri });
    } catch (e) {
      repos.notifyError(tr("ブラウザで開けません"), e);
    }
  }

  /** ファイル・差分のタブを閉じる。保存していない変更があれば確認する */
  async function closeDoc(d: DocTab) {
    if (d.dirty) {
      const message = tr("「{0}」に保存していない変更があります。閉じますか？", baseName(d.path));
      if (!(await askConfirm(message, { ok: tr("閉じる"), danger: true }))) return;
    }
    repos.closeDoc(d.id);
  }

  /**
   * ファイルのある worktree（指示の送り先）。区画の worktree を切り替えてもファイルのタブは残るので、区画の worktree ではなく
   * ファイルのパスで決める。git の worktree の外なら区画の worktree
   */
  function fileWorktree(d: DocTab, p: Pane): string {
    return headOf(d.repoId, d.path)?.worktree ?? p.path;
  }

  /**
   * 差分・ファイルからの指示の送り先の候補。worktree の動いているターミナル（エージェントが動いていないものはシェルと
   * 添える）と、新しくエージェントを起動して渡すもの。最初は、エージェントが動いているターミナルがあればそれ、
   * なければ最後に使った CLI を新しく起動する（シェルにそのまま貼ると、コマンドとして読まれてしまうため）
   */
  function agentTargets(repoId: number, worktree: string): AgentTargets {
    const { terms, preferred } = repos.agentTargets(repoId, worktree);
    return {
      options: [
        ...terms.map((t) => ({
          value: `term:${t.id}`,
          label: t.agent ? tr("{0} に貼る", termLabel(t)) : tr("{0} に貼る（シェル）", termLabel(t)),
        })),
        ...AGENT_CLIS.map((cli) => ({ value: `new:${cli}`, label: tr("新しく {0} を起動して渡す", cli) })),
      ],
      initial: preferred ? `term:${preferred.id}` : `new:${agentCli}`,
    };
  }

  /** 指示を送る。新しく起動したときは、その CLI を次からの既定にする */
  function sendToAgent(repoId: number, worktree: string, text: string, dest: string) {
    if (dest.startsWith("term:")) {
      repos.pasteToTerminal(Number(dest.slice(5)), text);
      return;
    }
    const cli = AGENT_CLIS.find((c) => `new:${c}` === dest);
    if (!cli) return;
    agentCli = cli;
    scheduleSave();
    repos.startAgent(repoId, worktree, cli, agentCommand(cli, text));
  }

  /** ターミナルをまとめて閉じる。動いているものが 2 個以上なら確認する（中のエージェントも止まるため） */
  async function closeTerminals(terms: TermTab[]) {
    const running = terms.filter((t) => !t.exited).length;
    if (running > 1) {
      const message = tr("ターミナル {0} 個を閉じますか？中で動いているプログラムも止まります。", running);
      if (!(await askConfirm(message, { ok: tr("閉じる"), danger: true }))) return;
    }
    for (const t of terms) repos.closeTerminal(t.id);
  }

  /** ファイル・差分のタブをまとめて閉じる。保存していない変更のあるものがあれば確認する */
  async function closeDocs(docs: DocTab[]) {
    const dirty = docs.filter((d) => d.dirty).length;
    if (dirty > 0) {
      const message = tr("保存していない変更のあるファイルが {0} 個あります。閉じますか？", dirty);
      if (!(await askConfirm(message, { ok: tr("閉じる"), danger: true }))) return;
    }
    for (const d of docs) repos.closeDoc(d.id);
  }

  /**
   * 区画のタブの右クリックメニュー。まとめて閉じるのは、押したタブと同じ種類（ターミナル・ファイル）のタブだけ
   * （ファイルを片づけるつもりで、エージェントの動いているターミナルまで閉じないように）
   */
  function openTabMenu(e: MouseEvent, p: Pane, tab: { term: TermTab } | { doc: DocTab }) {
    e.preventDefault();
    let items: MenuItem[];
    if ("term" in tab) {
      const terms = repos.termsIn(p);
      const i = terms.indexOf(tab.term);
      const others = terms.filter((t) => t !== tab.term);
      const right = terms.slice(i + 1);
      items = [
        { label: tr("閉じる"), action: () => repos.closeTerminal(tab.term.id) },
        {
          label: tr("その他のターミナルを閉じる"),
          action: () => void closeTerminals(others),
          disabled: !others.length,
        },
        { label: tr("右側のターミナルを閉じる"), action: () => void closeTerminals(right), disabled: !right.length },
        { label: tr("ターミナルをすべて閉じる"), action: () => void closeTerminals(terms) },
        "separator",
        { label: tr("パスをコピー"), hint: "worktree", action: () => repos.copy(p.path, tr("パス")) },
        { label: tr("エクスプローラーで開く"), hint: "worktree", action: () => repos.reveal(p.repoId, p.path, false) },
      ];
    } else {
      const d = tab.doc;
      const docs = p.docs;
      const i = docs.indexOf(d);
      const others = docs.filter((x) => x !== d);
      const right = docs.slice(i + 1);
      const abs = d.kind === "diff" ? joinPath(d.worktree, d.path) : d.path;
      const rel = d.kind === "diff" ? d.path : relPath(p.path, d.path);
      items = [
        { label: tr("閉じる"), action: () => void closeDoc(d) },
        { label: tr("その他のファイルを閉じる"), action: () => void closeDocs(others), disabled: !others.length },
        { label: tr("右側のファイルを閉じる"), action: () => void closeDocs(right), disabled: !right.length },
        { label: tr("ファイルをすべて閉じる"), action: () => void closeDocs([...docs]) },
        "separator",
        { label: tr("パスをコピー"), action: () => repos.copy(abs, tr("パス")) },
        { label: tr("相対パスをコピー"), action: () => repos.copy(rel, tr("相対パス")) },
        {
          label: tr("エクスプローラーで表示"),
          action: () => repos.reveal(d.repoId, abs, true),
          disabled: d.kind === "diff" && d.status === "D",
        },
      ];
    }
    panelMenu = { kind: "tab", ...menuPosition(e), items };
  }

  /** 区画を閉じる。保存していない変更のあるファイルがあれば確認する */
  async function closePane(p: Pane) {
    const dirty = repos.dirtyDocs(p.id);
    if (dirty.length > 0) {
      const message = tr("保存していない変更のあるファイルが {0} 個あります。区画を閉じますか？", dirty.length);
      if (!(await askConfirm(message, { ok: tr("閉じる"), danger: true }))) return;
    }
    repos.closePane(p.id);
  }

  /** ファイルを指定して開く（Ctrl+P・Ctrl+Shift+P） */
  let quickOpen = $state(false);

  const builtinPresets: TerminalPreset[] = AGENT_CLIS.map((cli) => ({ name: AGENT_NAMES[cli], command: cli }));
  const presetCommands = new PresetCommandCache();
  $effect(() => {
    if (!loaded) return;
    const pane = repos.focusedPane;
    const repo = pane && repos.find(pane.repoId);
    if (pane && repo) void presetCommands.check(repo.distro, pane.path);
  });
  let presetEditor = $state<Repo | null>(null);
  let panelMenu = $state<
    | { kind: "blocked"; anchor: HTMLElement; x: number; y: number }
    | { kind: "presets"; paneId: number; anchor: HTMLElement; x: number; y: number; items: MenuItem[] }
    | { kind: "tab"; anchor?: undefined; x: number; y: number; items: MenuItem[] }
    | null
  >(null);
  const blockedTerminals = $derived(repos.blockedTerminals);
  const menuItems = $derived.by(() => {
    if (!panelMenu) return [];
    if (panelMenu.kind !== "blocked") return panelMenu.items;
    return blockedTerminals.map(({ repo, group, term }) => ({
      label: `${baseName(repo.path)} › ${worktreeLabel(repo, group.path)} › ${termLabel(term)}`,
      hint: term.status ? statusLabel(term.status) : undefined,
      action: () => repos.jumpToBlockedTerminal(term.id),
    }));
  });
  $effect(() => {
    if (panelMenu?.kind === "blocked" && blockedTerminals.length === 0) panelMenu = null;
  });

  function toggleBlockedMenu(anchor: HTMLElement) {
    const rect = anchor.getBoundingClientRect();
    panelMenu = panelMenu?.kind === "blocked" ? null : { kind: "blocked", anchor, x: rect.left, y: rect.top - 4 };
  }

  /** ファイルのある git の worktree と HEAD（worktree の中に別の worktree があれば、深いほう） */
  function headOf(repoId: number, path: string): HeadRef | null {
    const repo = repos.find(repoId);
    if (repo?.status?.kind !== "repo") return null;
    let found: HeadRef | null = null;
    for (const w of repo.status.worktrees) {
      const base = w.path.replace(/\/+$/, "");
      if (w.bare || !w.head || !path.startsWith(base + "/")) continue;
      if (found && found.worktree.length >= base.length) continue;
      found = {
        gitDistro: repo.distro,
        worktree: base,
        path: path.slice(base.length + 1),
        commit: w.head,
      };
    }
    return found;
  }

  /** worktree の HEAD のコミット（git でない・見つからないときは null） */
  function headCommitOf(repoId: number, worktree: string): string | null {
    const repo = repos.find(repoId);
    if (repo?.status?.kind !== "repo") return null;
    return repo.status.worktrees.find((w) => w.path === worktree)?.head ?? null;
  }

  /**
   * 開こうとしたファイルがなかったとき、消したファイルなら HEAD の内容の差分に、名前を変える前のパスなら
   * 名前の変更の差分に切り替える（ターミナルの git status のパスを押したときなど）
   */
  async function openMissing(docId: number, head: HeadRef | null) {
    if (!head) return;
    const changes = await gitChanges(head.gitDistro, head.worktree).catch(() => []);
    const change =
      changes.find((c) => c.path === head.path && c.kind === "D") ?? changes.find((c) => c.orig === head.path);
    if (change) repos.replaceWithDiff(docId, head.worktree, change);
  }

  function presetsFor(repo: Repo): RepoTerminalPresets | undefined {
    return terminalPresets.find((entry) => entry.path === repo.path && repos.sameDistro(entry.distro, repo.distro));
  }

  function savePresets(repo: Repo, presets: TerminalPreset[]) {
    const previous = presetsFor(repo);
    terminalPresets = terminalPresets.filter((entry) => entry !== previous);
    if (presets.length > 0)
      terminalPresets.push({ distro: repo.distro ?? home?.distro ?? null, path: repo.path, presets });
    scheduleSave(true);
  }

  async function togglePresetMenu(anchor: HTMLElement, pane: Pane) {
    if (panelMenu?.anchor === anchor) {
      panelMenu = null;
      return;
    }
    const repo = repos.find(pane.repoId);
    if (!repo) return;
    const { id, path } = pane;
    const checked = presetCommands.check(repo.distro, path);
    const launch = (preset?: TerminalPreset) => {
      const current = repos.pane(id);
      if (current?.repoId !== repo.id || current.path !== path) return;
      repos.addTerminal(id, preset?.command, preset?.name);
      repos.focusPane(id);
    };
    const custom = presetsFor(repo)?.presets ?? [];
    const items = (available?: string[] | null): MenuItem[] => [
      { label: tr("シェル"), action: () => launch() },
      ...builtinPresets.map((preset) => {
        const disabled = !available?.includes(preset.command);
        return {
          label: preset.name,
          action: () => {
            // 更新中の結果を表示している間に選ばれた場合は、確認が終わってから開く
            void checked.then((commands) => {
              if (commands?.includes(preset.command)) launch(preset);
              else repos.notify(`${preset.name}: ${tr(commands === null ? "確認できません" : "未インストール")}`, true);
            });
          },
          disabled,
          hint: disabled
            ? available === undefined
              ? tr("確認中…")
              : available === null
                ? tr("確認できません")
                : tr("未インストール")
            : undefined,
        };
      }),
      ...custom
        .filter((preset) => isTerminalCommand(preset.command))
        .map((preset) => ({ label: preset.name, action: () => launch(preset) })),
      "separator",
      { label: tr("リポジトリのプリセットを編集…"), action: () => (presetEditor = repo) },
    ];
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

  /** リポジトリを閉じる。動いているターミナルか、保存していない変更のあるファイルがあれば確認する */
  async function closeRepo(r: Repo) {
    const running = r.groups.flatMap((g) => g.terms).filter((t) => !t.exited).length;
    if (running > 0) {
      const message = tr("「{0}」のターミナル {1} 個を閉じますか？", baseName(r.path), running);
      if (!(await askConfirm(message, { ok: tr("閉じる"), danger: true }))) return;
    }
    const dirty = repos.docsOf(r.id).filter((d) => d.dirty).length;
    if (dirty > 0) {
      const message = tr("保存していない変更のあるファイルが {0} 個あります。閉じますか？", dirty);
      if (!(await askConfirm(message, { ok: tr("閉じる"), danger: true }))) return;
    }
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
    if (presetEditor || confirmRequest()) return;
    const action = matchShortcut(e);
    if (!action) return;
    e.preventDefault();
    panelMenu = null;
    const pane = repos.focusedPane;
    switch (action) {
      case "newTerminal":
        if (pane) repos.addTerminal(pane.id);
        break;
      case "closeTerminal": {
        const doc = repos.activeDoc(pane);
        const t = pane && repos.termsIn(pane).find((t) => t.id === pane.activeTermId);
        if (doc) closeDoc(doc);
        else if (t) repos.closeTerminal(t.id);
        break;
      }
      case "quickOpen":
        if (pane) quickOpen = true;
        break;
      case "showFiles":
        setSidebarMode("files");
        break;
      case "showChanges":
        setSidebarMode("changes");
        break;
      case "splitRight":
        if (pane) repos.splitPane(pane.id, "right");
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
        repos.nextBlockedTerminal();
        break;
      case "openFolder":
        void openFolder();
        break;
      case "toggleSidebar":
        setSidebarHidden(!sidebarHidden);
        break;
    }
  }

  function setSidebarMode(mode: SidebarMode) {
    sidebarMode = mode;
    if (sidebarHidden) sidebarHidden = false;
    scheduleSave();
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

  // ---- 区画とターミナルの位置 ----
  // ターミナルは区画の中に置かず、右側全体に重ねた層に置いて区画の本体の位置に合わせる。
  // 区画を分けたり移したりしても、ターミナル（xterm.js とシェル）を作り直さずに済む
  let rightEl = $state<HTMLElement>();
  // 要素の登録だけに使い、画面の描き直しのきっかけにはしない（位置は bodyRects で知らせる）
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const paneEls = new Map<number, HTMLElement>();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const bodyEls = new Map<number, HTMLElement>();
  /** 区画の本体の位置（右側の左上から） */
  let bodyRects = $state<Record<number, Rect>>({});

  function measure() {
    if (!rightEl) return;
    const base = rightEl.getBoundingClientRect();
    const next: Record<number, Rect> = {};
    for (const [id, el] of bodyEls) {
      const r = el.getBoundingClientRect();
      next[id] = { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height };
    }
    bodyRects = next;
  }
  const observer = new ResizeObserver(measure);
  $effect(() => {
    if (!rightEl) return;
    observer.observe(rightEl);
    return () => observer.disconnect();
  });

  // 区画が 1 つから 2 つになるときなどは、同じ区画の要素が作り直される。新しい要素の登録が古い要素の後始末より
  // 先に来ることがあるので、後始末では自分が登録したままのときだけ消す
  // 同じ要素が別の区画に使い回されたときは、ID を付け替える（update）
  function trackPane(el: HTMLElement, id: number) {
    paneEls.set(id, el);
    return {
      update(next: number) {
        if (paneEls.get(id) === el) paneEls.delete(id);
        id = next;
        paneEls.set(id, el);
      },
      destroy() {
        if (paneEls.get(id) === el) paneEls.delete(id);
      },
    };
  }

  function trackBody(el: HTMLElement, id: number) {
    bodyEls.set(id, el);
    observer.observe(el);
    measure();
    return {
      update(next: number) {
        if (bodyEls.get(id) === el) bodyEls.delete(id);
        id = next;
        bodyEls.set(id, el);
        measure();
      },
      destroy() {
        observer.unobserve(el);
        if (bodyEls.get(id) === el) bodyEls.delete(id);
        measure();
      },
    };
  }

  drag.paneAt = (x, y) => {
    for (const [paneId, el] of paneEls) {
      const r = el.getBoundingClientRect();
      if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) {
        return { paneId, rect: { x: r.left, y: r.top, w: r.width, h: r.height } };
      }
    }
    return null;
  };
  drag.ondrop = (paneId, zone, source) => repos.drop(paneId, zone, source);

  let repoTabsEl = $state<HTMLElement>();
  /** 上段のタブから始めたドラッグがタブの列の上にあれば、並べ替えで入る位置（タブの真ん中より左ならその前） */
  drag.reorderAt = (x, y, source) => {
    if (source.kind !== "worktree" || !source.tab || !repoTabsEl) return null;
    const bar = repoTabsEl.getBoundingClientRect();
    if (x < bar.left || x >= bar.right || y < bar.top || y >= bar.bottom) return null;
    const tabs = [...repoTabsEl.querySelectorAll<HTMLElement>(":scope > .tab")].map((el) => el.getBoundingClientRect());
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

  /** 区画の見出し（区画が 2 つ以上のとき） */
  function paneLabel(p: Pane): string {
    const repo = repos.find(p.repoId);
    if (!repo) return baseName(p.path);
    const w = repo.status?.kind === "repo" ? repo.status.worktrees.find((w) => w.path === p.path) : undefined;
    return repo.path === p.path && !w ? baseName(repo.path) : `${baseName(repo.path)} › ${worktreeLabel(repo, p.path)}`;
  }

  function paneTitle(p: Pane): string {
    const repo = repos.find(p.repoId);
    return `${repo?.distro ?? home?.distro ?? ""}:${p.path}`;
  }
  /** 隠したときの帯に出すブランチ名 */
  const railLabel = $derived(activeRepo ? worktreeLabel(activeRepo, activeRepo.selected) : "");
</script>

<svelte:window bind:innerWidth={windowWidth} onkeydown={onKeydown} oncontextmenu={onContextMenu} />

<main>
  <nav class="tabs repo-tabs" bind:this={repoTabsEl}>
    {#each repos.list as r (r.id)}
      {@const mark = termsMark(r.groups.flatMap((g) => g.terms))}
      <div
        class="tab"
        class:active={r.id === repos.activeId}
        class:shown={r.id !== repos.activeId && repos.panes.some((p) => p.repoId === r.id)}
        title={tr("{0}:{1}（ドラッグでタブを並べ替える・区画に出す）", r.distro ?? home?.distro ?? "", r.path)}
        role="tab"
        tabindex="-1"
        aria-selected={r.id === repos.activeId}
        onclick={() => repos.select(r.id)}
        onkeydown={() => {}}
        onpointerdown={(e) =>
          drag.start(e, { kind: "worktree", repoId: r.id, path: r.selected, tab: true }, baseName(r.path))}
        onauxclick={(e) => onAuxClick(e, () => closeRepo(r))}
      >
        <StatusMark status={mark.status} unread={mark.unread} />
        <span class="label">{baseName(r.path)}</span>
        {#if r.error || r.fetchError}<span class="warn" title={r.error || r.fetchError}>⚠</span>{/if}
        <button
          class="close"
          title={tr("閉じる")}
          onclick={(e) => {
            e.stopPropagation();
            closeRepo(r);
          }}
        >
          ×
        </button>
      </div>
    {/each}
    <button class="add" title={tr("フォルダを開く（Ctrl+Shift+O）")} onclick={openFolder}>+</button>
    {#if error}<span class="error" title={error}>{error}</span>{/if}
    <div class="theme" role="radiogroup" aria-label={tr("画面の明るさ")}>
      {#each THEMES as t (t)}
        <button
          role="radio"
          aria-checked={getTheme() === t}
          class:on={getTheme() === t}
          title={themeLabel(t)}
          disabled={!loaded}
          onclick={() => {
            setTheme(t);
            scheduleSave(true);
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
      disabled={!loaded}
      onchange={(e) => {
        setLanguage(e.currentTarget.value === "en" ? "en" : "ja");
        scheduleSave(true);
      }}
    >
      <option value="ja" lang="ja">日本語</option>
      <option value="en" lang="en">English</option>
    </select>
  </nav>

  <div
    class="body"
    class:no-repo={!activeRepo}
    class:rail={activeRepo && sidebarHidden}
    style:--sidebar-width="{visibleSidebarWidth}px"
  >
    {#if activeRepo && sidebarHidden}
      <button class="rail-bar" title={tr("左の一覧を出す（Ctrl+Shift+B）")} onclick={() => setSidebarHidden(false)}>
        <span class="rail-icon">»</span>
        <span class="rail-label">{railLabel}</span>
      </button>
    {:else if activeRepo}
      <Sidebar
        {repos}
        repo={activeRepo}
        mode={sidebarMode}
        onmode={setSidebarMode}
        onhide={() => setSidebarHidden(true)}
        {agentCli}
        onagentcli={(cli) => {
          agentCli = cli;
          scheduleSave();
        }}
        {now}
      />
      <SidebarResize
        width={visibleSidebarWidth}
        min={sidebarMin}
        max={sidebarMax}
        onresize={(width) => (sidebarWidth = width)}
        onresized={() => scheduleSave(true)}
      />
    {/if}
    <section class="right" bind:this={rightEl}>
      {#if repos.layout}
        <LayoutView node={repos.layout} pane={paneView} onresized={scheduleSave} />
      {:else}
        <div class="empty"><button onclick={openFolder}>{tr("フォルダを開く")}</button></div>
      {/if}
      <div class="screens">
        <!-- すべてのターミナルをここに置き、画面に出すものだけを区画の位置に重ねる（裏でも動き続ける） -->
        {#each repos.list as r (r.id)}
          {#each r.groups as g (g.path)}
            {#each g.terms as t (t.id)}
              {@const rect = t.pane != null && repos.visible(t) ? bodyRects[t.pane] : undefined}
              <PaneSlot {rect} onactivate={() => repos.focusPane(t.pane)}>
                <Terminal
                  cwd={g.path}
                  distro={r.distro}
                  active={rect != null}
                  focused={rect != null && t.pane === repos.focusedPaneId}
                  focusRequest={t.focusRequest}
                  pasteRequest={t.paste}
                  onpasted={() => (t.paste = null)}
                  ontitle={(title) => repos.setTitle(r.id, g.path, t.id, title)}
                  onunread={() => repos.markUnread(r.id, g.path, t.id)}
                  onlink={(uri) => repos.copy(uri, tr("リンク"))}
                  onopenurl={openUrl}
                  onstatus={(s) => repos.setStatus(r.id, g.path, t.id, s)}
                  onexit={() => repos.markExited(r.id, g.path, t.id)}
                  startupCommand={t.command}
                />
              </PaneSlot>
            {/each}
          {/each}
        {/each}
        <!-- ファイル・差分のタブも同じ層に置く（区画を分けても作り直さず、保存していない変更が消えない） -->
        {#each repos.panes as p (p.id)}
          {#each p.docs as d (d.id)}
            {@const rect = p.activeDocId === d.id ? bodyRects[p.id] : undefined}
            <PaneSlot {rect} onactivate={() => repos.focusPane(p.id)}>
              {#if d.kind === "file"}
                <FileView
                  distro={repos.distroName(d.repoId)}
                  path={d.path}
                  label={relPath(p.path, d.path)}
                  line={d.line}
                  head={headOf(d.repoId, d.path)}
                  onmissing={() => void openMissing(d.id, headOf(d.repoId, d.path))}
                  agentTargets={() => agentTargets(d.repoId, fileWorktree(d, p))}
                  notePath={relPath(fileWorktree(d, p), d.path)}
                  onagent={(text, dest) => sendToAgent(d.repoId, fileWorktree(d, p), text, dest)}
                  active={rect != null}
                  oncopy={(text, what) => repos.copy(text, what)}
                  ondirty={(dirty) => repos.setDocDirty(d.id, dirty)}
                />
              {:else}
                <DiffView
                  distro={repos.distroName(d.repoId)}
                  gitDistro={repos.find(d.repoId)?.distro ?? null}
                  worktree={d.worktree}
                  path={d.path}
                  orig={d.orig}
                  status={d.status}
                  headCommit={headCommitOf(d.repoId, d.worktree)}
                  active={rect != null}
                  onopen={() => repos.openFile(joinPath(d.worktree, d.path))}
                  ondiscard={() =>
                    repos.discard(d.repoId, d.worktree, { path: d.path, orig: d.orig, kind: d.status, staged: false })}
                  agentTargets={() => agentTargets(d.repoId, d.worktree)}
                  onagent={(text, dest) => sendToAgent(d.repoId, d.worktree, text, dest)}
                  onmode={(mode) => {
                    diffMode = mode;
                    scheduleSave();
                  }}
                />
              {/if}
            </PaneSlot>
          {/each}
        {/each}
      </div>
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
      presets={presetsFor(repo)?.presets ?? []}
      onsave={(presets) => savePresets(repo, presets)}
      onclose={() => (presetEditor = null)}
    />
  {/if}
  {#if quickOpen && repos.focusedPane}
    {@const fp = repos.focusedPane}
    <QuickOpen
      gitDistro={repos.find(fp.repoId)?.distro ?? null}
      root={fp.path}
      onpick={(path, line) => {
        quickOpen = false;
        repos.openFile(path.startsWith("/") ? path : joinPath(fp.path, path), line);
      }}
      onclose={() => (quickOpen = false)}
    />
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
  {@const p = repos.pane(id)}
  {#if p}
    {@const terms = repos.termsIn(p)}
    {@const multi = repos.panes.length > 1}
    <div
      class="pane"
      class:focused={multi && p.id === repos.focusedPaneId}
      role="group"
      aria-label={paneLabel(p)}
      use:trackPane={p.id}
      onpointerdown={() => repos.focusPane(p.id)}
    >
      <div class="pane-head">
        <nav class="tabs term-tabs">
          {#each terms as t (t.id)}
            <div
              class="tab"
              class:active={p.activeDocId == null && t.id === p.activeTermId}
              class:exited={t.exited}
              title={tr("{0}（ドラッグで区画を分割・移動）", termLabel(t))}
              role="tab"
              tabindex="-1"
              aria-selected={p.activeDocId == null && t.id === p.activeTermId}
              onclick={() => repos.selectTerminal(t.id)}
              onkeydown={() => {}}
              onpointerdown={(e) => drag.start(e, { kind: "term", termId: t.id }, termLabel(t))}
              onauxclick={(e) => onAuxClick(e, () => repos.closeTerminal(t.id))}
              oncontextmenu={(e) => openTabMenu(e, p, { term: t })}
            >
              <StatusMark status={t.status} unread={t.unread} />
              <span class="label">{termLabel(t)}</span>
              <button
                class="close"
                title={tr("閉じる（Ctrl+Shift+W）")}
                onclick={(e) => {
                  e.stopPropagation();
                  repos.closeTerminal(t.id);
                }}
              >
                ×
              </button>
            </div>
          {/each}
          {#each p.docs as d (d.id)}
            <div
              class="tab doc"
              class:active={d.id === p.activeDocId}
              class:preview={d.preview}
              title={`${d.kind === "diff" ? tr("{0} の差分（HEAD ↔ 作業中）", d.path) : d.path}${d.preview ? tr("（仮のタブ。ダブルクリックで確定）") : ""}`}
              role="tab"
              tabindex="-1"
              aria-selected={d.id === p.activeDocId}
              onclick={() => repos.selectDoc(d.id)}
              ondblclick={() => repos.pinDoc(d.id)}
              onkeydown={() => {}}
              onauxclick={(e) => onAuxClick(e, () => closeDoc(d))}
              oncontextmenu={(e) => openTabMenu(e, p, { doc: d })}
            >
              <FileIcon name={d.path} />
              <span class="label">{baseName(d.path)}</span>
              {#if d.kind === "diff"}<span class="doc-icon" title={tr("差分")}>±</span>{/if}
              {#if d.dirty}<span class="doc-dirty" title={tr("保存していない変更があります")}>●</span>{/if}
              <button
                class="close"
                title={tr("閉じる（Ctrl+Shift+W）")}
                onclick={(e) => {
                  e.stopPropagation();
                  closeDoc(d);
                }}
              >
                ×
              </button>
            </div>
          {/each}
          <button
            class="add terminal-launch"
            title={tr("起動プリセット")}
            aria-label={tr("起動プリセット")}
            aria-haspopup="menu"
            aria-expanded={panelMenu?.kind === "presets" && panelMenu.paneId === p.id}
            onclick={(e) => togglePresetMenu(e.currentTarget, p)}
          >
            +
          </button>
        </nav>
        {#if multi}<span class="pane-label" title={paneTitle(p)}>{paneLabel(p)}</span>{/if}
        <div class="pane-tools">
          <button title={tr("ファイルを開く（Ctrl+P）")} onclick={() => (quickOpen = true)}>🔍</button>
          <button
            title={tr("右に分割（Ctrl+Shift+D）。Alt を押しながらで下に分割")}
            onclick={(e) => repos.splitPane(p.id, e.altKey ? "bottom" : "right")}
          >
            ◫
          </button>
          {#if multi}
            <button title={tr("区画を閉じる（中のターミナルは裏で動き続けます）")} onclick={() => closePane(p)}>
              ×
            </button>
          {/if}
        </div>
      </div>
      <div class="pane-body" use:trackBody={p.id}>
        {#if terms.length === 0 && p.activeDocId == null}
          <div class="empty"><button onclick={() => repos.addTerminal(p.id)}>{tr("ターミナルを開く")}</button></div>
        {/if}
      </div>
    </div>
  {/if}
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
  /* ターミナルの層。区画の本体の位置に重ねる。区画の見出しの操作を邪魔しないよう、ターミナル以外は素通しにする */
  .screens {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
  .empty {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    background: var(--bg);
  }

  /* 区画は角の丸いカード。ターミナルは別の層（PaneSlot）に重ねるので、そちらも同じ丸みで切る */
  .pane {
    display: grid;
    flex: 1;
    grid-template-rows: auto 1fr;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--panel);
  }
  .pane-head {
    display: flex;
    min-width: 0;
    background: var(--panel);
    box-shadow: inset 0 -1px 0 var(--border);
  }
  /* タブの幅を先に取る（右の場所の表示は残りの幅で縮む） */
  .pane-head .tabs {
    flex: 1 1 auto;
    min-width: 0;
    box-shadow: none;
  }
  /* フォーカスしている区画（区画が 2 つ以上のとき）は、カードの縁を水色にする */
  .pane.focused {
    border-color: color-mix(in srgb, var(--accent) 70%, var(--border));
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 25%, transparent);
  }
  /* 区画の場所（区画が 2 つ以上のとき）。右端に控えめに出し、狭いときはタブより先に縮める */
  .pane-label {
    flex: 0 1000 auto;
    align-self: center;
    min-width: 0;
    max-width: 40%;
    padding-left: 8px;
    overflow: hidden;
    color: var(--muted);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pane.focused .pane-label {
    color: var(--text);
  }
  .pane-tools {
    display: flex;
    flex: none;
    align-items: center;
    gap: 2px;
    padding: 0 6px;
  }
  .pane-tools button {
    padding: 0 6px;
    border: none;
    background: transparent;
    color: var(--muted);
    font-size: 15px;
    line-height: 1.4;
  }
  .pane-tools button:hover {
    background: var(--panel-2);
    color: var(--text);
  }
  .pane-body {
    position: relative;
    min-height: 0;
    background: var(--term-bg);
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
    border-radius: var(--radius-sm) var(--radius-sm) 0 0;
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
  /* フォーカスしていない区画に出しているリポジトリ */
  .tab.shown {
    color: var(--text);
  }
  /* 区画の選んでいるタブは、下のターミナルと同じ地にしてつなげる（見出しと本体の間に段を作らない） */
  .term-tabs .tab.active {
    border-color: var(--term-bg);
    background: var(--term-bg);
    color: var(--ink-text);
  }
  .term-tabs .tab.active .doc-icon,
  .term-tabs .tab.active .close {
    color: var(--ink-muted);
  }
  .term-tabs .tab.active .close:hover {
    background: var(--ink-hover);
    color: var(--ink-text);
  }
  .doc-icon {
    flex: none;
    color: var(--muted);
    font-family: var(--mono);
  }
  /* 仮のタブ（VS Code と同じく斜体） */
  .tab.preview .label {
    font-style: italic;
  }
  .doc-dirty {
    flex: none;
    color: var(--warn);
    font-size: 11px;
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
  .warn {
    flex: none;
    color: var(--warn);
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
  .terminal-launch {
    flex: none;
    min-width: 28px;
    min-height: 24px;
  }
  .terminal-launch:hover,
  .terminal-launch[aria-expanded="true"] {
    background: var(--panel-2);
    color: var(--text);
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
