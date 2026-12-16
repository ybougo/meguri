import { getLanguage, setLanguage, tr } from "$lib/i18n/i18n.svelte";
import { getTheme, setTheme } from "$lib/state/theme.svelte";
import { AGENT_CLIS, type AgentCli } from "$lib/domain/agent";
import { toDiffMode, toSidebarMode, type DiffMode, type SidebarMode } from "$lib/domain/settings";
import type { AppSettings, RepoTerminalPresets, TerminalPreset } from "$lib/ipc/settings";
import type { Repo, Repos } from "$lib/state/repos.svelte";

/** 設定ファイルの読み書き（本物は src/lib/app/backends.ts で組み立てて渡し、テストでは差し替える） */
export interface SettingsBackend {
  /** 保存した設定。初めての起動なら null。読めなければ投げる */
  load(): Promise<AppSettings | null>;
  save(settings: AppSettings): Promise<void>;
}

/** 設定と一緒に保存する、開いているリポジトリと区画の並び（Repos のうち使うところだけ） */
export type SavedWorkspace = Pick<Repos, "entries" | "sameDistro" | "defaultDistro">;

/** 左の一覧の幅の下限（px） */
export const SIDEBAR_MIN = 180;

/** まとめて保存するまで待つ時間 */
const SAVE_DELAY_MS = 500;

/**
 * 画面の設定（左の一覧・差分の形・エージェントの CLI・起動プリセットなど）と、設定ファイルへの保存。
 * 開いているリポジトリと区画の並びは Repos から取って一緒に保存する。設定ファイルは SettingsBackend を通して読み書きする
 */
export class Preferences {
  /** 自動 fetch の間隔（分）。0 なら自動では fetch しない */
  fetchIntervalMin = 5;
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
   * 読めなかったときは null（読めなかったときは onerror で知らせ、そのあいだは保存しない）
   */
  async load(): Promise<AppSettings | null> {
    const settings = await this.backend.load().catch((e) => {
      this.saveBlocked = true;
      this.onerror(tr("設定を読み込めないので、このあいだの変更は保存しません: {0}", e));
      return null;
    });
    if (!settings) return null;
    setLanguage(settings.language === "ja" ? "ja" : "en");
    setTheme(settings.theme);
    this.fetchIntervalMin = settings.fetch_interval_min;
    this.sidebarMode = toSidebarMode(settings.sidebar_mode);
    this.sidebarHidden = settings.sidebar_hidden;
    this.sidebarWidth = Math.max(SIDEBAR_MIN, settings.sidebar_width);
    this.diffMode = toDiffMode(settings.diff_mode);
    this.agentCli = AGENT_CLIS.find((c) => c === settings.agent_cli) ?? "claude";
    this.terminalPresets = settings.terminal_presets;
    return settings;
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

  setDiffMode(mode: DiffMode) {
    this.diffMode = mode;
    this.scheduleSave();
  }

  /** リポジトリの起動プリセット（ディストリビューションとパスの組で覚えている） */
  presetsFor(repo: Repo): RepoTerminalPresets | undefined {
    return this.terminalPresets.find(
      (entry) => entry.path === repo.path && this.workspace.sameDistro(entry.distro, repo.distro),
    );
  }

  /** リポジトリの起動プリセットを保存する。空なら消す */
  savePresets(repo: Repo, presets: TerminalPreset[]) {
    const previous = this.presetsFor(repo);
    this.terminalPresets = this.terminalPresets.filter((entry) => entry !== previous);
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
      agent_cli: this.agentCli,
      terminal_presets: this.terminalPresets,
    };
  }
}
