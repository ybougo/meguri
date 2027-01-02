import { getLanguage, setLanguage, tr } from "$lib/i18n/i18n.svelte";
import { getTheme, setTheme } from "$lib/state/theme.svelte";
import { AGENT_CLIS, type AgentCli } from "$lib/domain/agent";
import { toDiffMode, toSidebarMode, type DiffMode, type SidebarMode } from "$lib/domain/settings";
import type { AppSettings, RepoTerminalPresets, TerminalPreset } from "$lib/ipc/settings";
import type { Repo } from "$lib/state/repos.svelte";
import type { Workspaces } from "$lib/state/workspaces.svelte";

/** 設定ファイルの読み書き（本物は src/lib/app/backends.ts で組み立てて渡し、テストでは差し替える） */
export interface SettingsBackend {
  /** 保存した設定。初めての起動なら null。読めなければ投げる */
  load(): Promise<AppSettings | null>;
  save(settings: AppSettings): Promise<void>;
}

/** 設定と一緒に保存する、ワークスペース（開いているリポジトリと区画の並び）。Workspaces のうち使うところだけ */
export type SavedWorkspace = Pick<
  Workspaces,
  "entries" | "sameDistro" | "defaultDistro" | "defaultHome" | "notes" | "pins"
>;

/** 左の一覧の幅の下限（px） */
export const SIDEBAR_MIN = 180;

/** ターミナルの文字の大きさ（px）の範囲と既定値 */
export const TERMINAL_FONT_SIZE = { min: 8, max: 32, default: 14 };

/** 自動 fetch の間隔（分）の選択肢。0 は自動では fetch しない */
export const FETCH_INTERVALS = [0, 1, 5, 10, 15, 30, 60];

/** まとめて保存するまで待つ時間 */
const SAVE_DELAY_MS = 500;

/**
 * 既定のディストリビューションとホームが分からないと開き直せない設定か（ディストリビューションの名前を書いていないものや、
 * ホームを `~` のまま書いたものがある）。wsl.exe に尋ねる時間がかかるので、要らなければ待たずに開き直す
 */
export function needsDefaults(s: Pick<AppSettings, "repos" | "workspaces" | "terminal_presets">): boolean {
  return [...s.repos, ...s.workspaces.flatMap((w) => w.repos), ...s.terminal_presets].some(
    (e) => e.distro === null || e.path === "~",
  );
}

/**
 * 画面の設定（左の一覧・差分の形・エージェントの CLI・起動プリセットなど）と、設定ファイルへの保存。
 * ワークスペース（開いているリポジトリと区画の並び）は Workspaces から取って一緒に保存する。設定ファイルは SettingsBackend を通して読み書きする
 */
export class Preferences {
  /** 自動 fetch の間隔（分）。0 なら自動では fetch しない */
  fetchIntervalMin = $state(5);
  /** ターミナルの文字の大きさ（px） */
  terminalFontSize = $state(TERMINAL_FONT_SIZE.default);
  sidebarMode = $state<SidebarMode>("branch");
  /** 左の一覧を隠している（左端に細い帯だけ出す） */
  sidebarHidden = $state(false);
  sidebarWidth = $state(300);
  /** 差分の表示の形（新しく開く差分に使う） */
  diffMode: DiffMode = "split";
  /** エージェントに頼むときに起動する CLI（最後に選んだもの） */
  agentCli = $state<AgentCli>("claude");
  terminalPresets = $state<RepoTerminalPresets[]>([]);
  /** 設定を読み終えた（それまでは保存しない。読む前の既定値で上書きしないように） */
  loaded = $state(false);

  private readonly workspace: SavedWorkspace;
  private readonly backend: SettingsBackend;
  /** 保存に失敗した・設定を読めなかったときに知らせる */
  private readonly onerror: (message: string) => void;
  /** 設定ファイルを読めなかった（このあいだは保存しない。読めなかったファイルを上書きして消さないように） */
  private saveBlocked = false;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  /** まとめて保存するために待っている保存（閉じる前に書き出す） */
  private pendingSave: (() => void) | null = null;
  private saving = Promise.resolve();

  constructor(workspace: SavedWorkspace, backend: SettingsBackend, onerror: (message: string) => void) {
    this.workspace = workspace;
    this.backend = backend;
    this.onerror = onerror;
  }

  /**
   * 保存した設定を読んで反映し、開き直すための設定を返す。初めての起動（設定ファイルがない）と、
   * 読めなかったときは null（読めなかったときは onerror で知らせ、そのあいだは保存しない）。
   * 既定のディストリビューションとホームが分からないと反映できない設定（{@link needsDefaults}）なら、defaults を待つ
   */
  async load(defaults: Promise<unknown> = Promise.resolve()): Promise<AppSettings | null> {
    const settings = await this.backend.load().catch((e) => {
      this.saveBlocked = true;
      this.onerror(tr("設定を読み込めないので、このあいだの変更は保存しません: {0}", e));
      return null;
    });
    if (!settings) return null;
    if (needsDefaults(settings)) await defaults;
    setLanguage(settings.language === "ja" ? "ja" : "en");
    setTheme(settings.theme);
    this.fetchIntervalMin = settings.fetch_interval_min;
    this.sidebarMode = toSidebarMode(settings.sidebar_mode);
    this.sidebarHidden = settings.sidebar_hidden;
    this.sidebarWidth = Math.max(SIDEBAR_MIN, settings.sidebar_width);
    this.diffMode = toDiffMode(settings.diff_mode);
    this.terminalFontSize = clampFontSize(settings.terminal_font_size);
    this.agentCli = AGENT_CLIS.find((c) => c === settings.agent_cli) ?? "claude";
    this.terminalPresets = this.presetsWithHome(settings.terminal_presets);
    this.workspace.notes.load(settings.worktree_notes);
    this.workspace.pins.load(settings.pins);
    return settings;
  }

  /**
   * `~` のまま保存した起動プリセット（初めての起動で開いたホームのもの）を、ホームの絶対パスのものにする。
   * 開き直すときにタブのパスをホームの絶対パスにするので、合わせないと見つからない。
   * ディストリビューションの指定（名前で書いたものか、既定か）は変えない。既定を変えると別のものになるため。
   * 指定まで同じホームの絶対パスのものがあるときだけ、そちらに足す（同じ名前とコマンドのものは足さない）
   */
  private presetsWithHome(entries: RepoTerminalPresets[]): RepoTerminalPresets[] {
    const home = this.workspace.defaultHome;
    if (!home) return entries;
    const isHome = (entry: RepoTerminalPresets) => entry.path === "~" && this.workspace.sameDistro(entry.distro, null);
    const kept = entries.filter((entry) => !isHome(entry));
    for (const entry of entries.filter(isHome)) {
      const same = kept.find((k) => k.path === home && k.distro === entry.distro);
      if (same) {
        same.presets = mergePresets(same.presets, entry.presets);
      } else {
        kept.push({ ...entry, path: home });
      }
    }
    return kept;
  }

  /** 保存をやめる（開き直せなかったときなど。途中まで開いた状態で、保存した設定を上書きしないように） */
  blockSaving(message: string) {
    this.saveBlocked = true;
    clearTimeout(this.saveTimer);
    this.pendingSave = null;
    this.onerror(message);
  }

  /** 読み終えて、開き直した。ここから保存する */
  markLoaded() {
    this.loaded = true;
    this.scheduleSave();
  }

  /** 設定を保存する。連続した変更はまとめる（immediate ならすぐ） */
  scheduleSave(immediate = false) {
    if (!this.loaded || this.saveBlocked) return;
    clearTimeout(this.saveTimer);
    const save = () => {
      this.pendingSave = null;
      this.saving = this.saving
        .then(() => this.backend.save(this.snapshot()))
        .catch((e) => this.onerror(tr("設定を保存できません: {0}", e)));
    };
    if (immediate) {
      save();
    } else {
      this.pendingSave = save;
      this.saveTimer = setTimeout(save, SAVE_DELAY_MS);
    }
  }

  /** 待っている保存をすぐ書き出し、書き終わるのを待つ（ウィンドウを閉じる前） */
  async flushSave() {
    clearTimeout(this.saveTimer);
    this.pendingSave?.();
    await this.saving;
  }

  setSidebarMode(mode: SidebarMode) {
    this.sidebarMode = mode;
    this.sidebarHidden = false;
    this.scheduleSave();
  }

  setSidebarHidden(hidden: boolean) {
    this.sidebarHidden = hidden;
    this.scheduleSave();
  }

  setAgentCli(cli: AgentCli) {
    this.agentCli = cli;
    this.scheduleSave();
  }

  setFetchInterval(min: number) {
    this.fetchIntervalMin = Math.max(0, Math.floor(min));
    this.scheduleSave(true);
  }

  setTerminalFontSize(size: number) {
    this.terminalFontSize = clampFontSize(size);
    this.scheduleSave();
  }

  setDiffMode(mode: DiffMode) {
    this.diffMode = mode;
    this.scheduleSave();
  }

  /** リポジトリに当たる起動プリセットの組（ディストリビューションを名前で書いたものと既定にしたものがあれば両方） */
  private entriesFor(repo: Repo): RepoTerminalPresets[] {
    return this.terminalPresets.filter(
      (entry) => entry.path === repo.path && this.workspace.sameDistro(entry.distro, repo.distro),
    );
  }

  /**
   * リポジトリの起動プリセット（ディストリビューションとパスの組で覚えている）。当たる組が複数あれば、
   * 書いた順にまとめて出す（同じ名前とコマンドのものは 1 つ）
   */
  presetsFor(repo: Repo): TerminalPreset[] {
    return this.entriesFor(repo).reduce<TerminalPreset[]>((all, entry) => mergePresets(all, entry.presets), []);
  }

  /** リポジトリの起動プリセットを保存する。空なら消す。まとめて出していた組は、1 つの組にして書く */
  savePresets(repo: Repo, presets: TerminalPreset[]) {
    const previous = this.entriesFor(repo);
    this.terminalPresets = this.terminalPresets.filter((entry) => !previous.includes(entry));
    if (presets.length > 0) {
      this.terminalPresets.push({ distro: repo.distro ?? this.workspace.defaultDistro, path: repo.path, presets });
    }
    this.scheduleSave(true);
  }

  private snapshot(): AppSettings {
    return {
      ...this.workspace.entries(),
      language: getLanguage(),
      theme: getTheme(),
      fetch_interval_min: this.fetchIntervalMin,
      sidebar_mode: this.sidebarMode,
      sidebar_hidden: this.sidebarHidden,
      sidebar_width: this.sidebarWidth,
      diff_mode: this.diffMode,
      terminal_font_size: this.terminalFontSize,
      agent_cli: this.agentCli,
      terminal_presets: this.terminalPresets,
      worktree_notes: this.workspace.notes.entries(),
      pins: this.workspace.pins.entries(),
    };
  }
}

/** ターミナルの文字の大きさを範囲に収める（数でなければ既定値） */
export function clampFontSize(size: number): number {
  if (!Number.isFinite(size)) return TERMINAL_FONT_SIZE.default;
  return Math.min(TERMINAL_FONT_SIZE.max, Math.max(TERMINAL_FONT_SIZE.min, Math.round(size)));
}

/** `extra` のうち、`base` に同じ名前とコマンドのものがないものを後ろに足す */
function mergePresets(base: TerminalPreset[], extra: TerminalPreset[]): TerminalPreset[] {
  const added = extra.filter((p) => !base.some((q) => q.name === p.name && q.command === p.command));
  return [...base, ...added];
}
