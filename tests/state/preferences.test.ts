import { describe, expect, it, vi } from "vitest";
import type { AppSettings } from "$lib/ipc/settings";
import { Pins, WorktreeNotes, type Repo } from "$lib/state/repos.svelte";
import { needsDefaults, Preferences, type SavedWorkspace, type SettingsBackend } from "$lib/state/preferences.svelte";

// 表示言語と明るさは document に書くので、ここでは何もしない
vi.mock("$lib/i18n/i18n.svelte", () => ({ tr: (s: string) => s, getLanguage: () => "ja", setLanguage: vi.fn() }));
vi.mock("$lib/state/theme.svelte", () => ({ getTheme: () => "system", setTheme: vi.fn() }));

const workspace: SavedWorkspace = {
  entries: () => ({ repos: [], active: null, layout: null, workspaces: [], workspace: null }),
  sameDistro: (a, b) => a === b,
  defaultDistro: "Ubuntu",
  defaultHome: null,
  notes: new WorktreeNotes(),
  pins: new Pins(),
};

const stored: AppSettings = {
  repos: [{ distro: null, path: "/r", selected: null }],
  active: 0,
  language: "ja",
  theme: "dark",
  fetch_interval_min: 0,
  terminal_font_size: 99,
  sidebar_mode: "files",
  sidebar_hidden: true,
  sidebar_width: 10,
  diff_mode: "unified",
  agent_cli: "unknown-cli",
  terminal_presets: [],
  layout: null,
  workspaces: [],
  workspace: null,
  worktree_notes: [],
  pins: [],
};

function backend(load: () => Promise<AppSettings | null>) {
  return { load: vi.fn(load), save: vi.fn<SettingsBackend["save"]>(async () => {}) } satisfies SettingsBackend;
}

describe("画面の設定", () => {
  it("読んだ値を反映し、範囲の外や知らない値は直す", async () => {
    const prefs = new Preferences(
      workspace,
      backend(async () => stored),
      vi.fn(),
    );
    expect(await prefs.load()).toBe(stored);
    expect(prefs.sidebarMode).toBe("files");
    expect(prefs.sidebarWidth).toBe(180);
    expect(prefs.diffMode).toBe("unified");
    expect(prefs.agentCli).toBe("claude");
    expect(prefs.terminalFontSize).toBe(32);
  });

  it("設定の画面で変えた自動 fetch の間隔とターミナルの文字の大きさを保存する", async () => {
    vi.useFakeTimers();
    const b = backend(async () => stored);
    const prefs = new Preferences(workspace, b, vi.fn());
    await prefs.load();
    prefs.markLoaded();
    prefs.setFetchInterval(10);
    prefs.setTerminalFontSize(3);
    expect(prefs.terminalFontSize).toBe(8);
    prefs.setTerminalFontSize(Number.NaN);
    expect(prefs.terminalFontSize).toBe(14);
    prefs.setTerminalFontSize(17.4);
    await vi.runAllTimersAsync();
    expect(b.save.mock.calls.at(-1)?.[0]).toMatchObject({ fetch_interval_min: 10, terminal_font_size: 17 });
    vi.useRealTimers();
  });

  it("~ のまま保存した起動プリセットは、ディストリビューションの指定を変えずにホームの絶対パスのものにする", async () => {
    let defaultDistro = "Ubuntu";
    const home: SavedWorkspace = {
      ...workspace,
      sameDistro: (a, b) => (a ?? defaultDistro) === (b ?? defaultDistro),
      defaultHome: "/home/me",
    };
    const dev = { name: "dev", command: "bin/dev" };
    const log = { name: "log", command: "tail -f log" };
    const test = { name: "test", command: "make test" };
    const prefs = new Preferences(
      home,
      backend(async () => ({
        ...stored,
        terminal_presets: [
          { distro: "Ubuntu", path: "~", presets: [dev, log] },
          { distro: null, path: "/home/me", presets: [dev] },
          { distro: null, path: "~", presets: [dev, test] },
          { distro: "Debian", path: "~", presets: [dev] },
          // ホームと関係のない組は、既定と同じディストリビューションでもまとめない
          { distro: null, path: "/work", presets: [dev] },
          { distro: "Ubuntu", path: "/work", presets: [test] },
        ],
      })),
      vi.fn(),
    );
    await prefs.load();
    expect(prefs.terminalPresets).toEqual([
      { distro: null, path: "/home/me", presets: [dev, test] },
      { distro: "Debian", path: "~", presets: [dev] },
      { distro: null, path: "/work", presets: [dev] },
      { distro: "Ubuntu", path: "/work", presets: [test] },
      { distro: "Ubuntu", path: "/home/me", presets: [dev, log] },
    ]);

    // メニューには、当たる組をまとめて出す
    const homeTab = { distro: null, path: "/home/me" } as Repo;
    expect(prefs.presetsFor(homeTab)).toEqual([dev, test, log]);
    // 既定を変えると、Ubuntu を名前で書いた組は当たらなくなる
    defaultDistro = "Debian";
    expect(prefs.presetsFor(homeTab)).toEqual([dev, test]);
  });

  it("読み終えるまでは保存しない", async () => {
    vi.useFakeTimers();
    const b = backend(async () => stored);
    const prefs = new Preferences(workspace, b, vi.fn());
    prefs.scheduleSave(true);
    await prefs.load();
    expect(b.save).not.toHaveBeenCalled();
    prefs.markLoaded();
    await vi.runAllTimersAsync();
    expect(b.save).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("設定ファイルを読めなかったときは、知らせて保存しない（読めなかったファイルを上書きしない）", async () => {
    vi.useFakeTimers();
    const onerror = vi.fn();
    const b = backend(async () => Promise.reject(new Error("locked")));
    const prefs = new Preferences(workspace, b, onerror);
    expect(await prefs.load()).toBeNull();
    expect(onerror).toHaveBeenCalledTimes(1);
    prefs.markLoaded();
    prefs.setSidebarMode("changes");
    prefs.scheduleSave(true);
    await prefs.flushSave();
    await vi.runAllTimersAsync();
    expect(b.save).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("閉じる前に、まとめるために待っている保存を書き出す", async () => {
    vi.useFakeTimers();
    const b = backend(async () => null);
    const prefs = new Preferences(workspace, b, vi.fn());
    await prefs.load();
    prefs.markLoaded();
    await vi.runAllTimersAsync();
    b.save.mockClear();
    prefs.setSidebarHidden(true);
    expect(b.save).not.toHaveBeenCalled();
    await prefs.flushSave();
    expect(b.save).toHaveBeenCalledTimes(1);
    expect(b.save.mock.calls[0][0].sidebar_hidden).toBe(true);
    vi.useRealTimers();
  });
});

describe("保存をやめる", () => {
  it("開き直せなかったときは、待っている保存も含めて保存しない", async () => {
    vi.useFakeTimers();
    const onerror = vi.fn();
    const b = backend(async () => stored);
    const prefs = new Preferences(workspace, b, onerror);
    await prefs.load();
    prefs.blockSaving("開き直せません");
    prefs.markLoaded();
    prefs.setSidebarHidden(false);
    await prefs.flushSave();
    await vi.runAllTimersAsync();
    expect(onerror).toHaveBeenCalledWith("開き直せません");
    expect(b.save).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("worktree のメモを読み、変えたものを保存する", async () => {
    const notes = new WorktreeNotes();
    const note = { distro: "Ubuntu", common_dir: "/r/.git", path: "/r-a", text: "直す", pending: false };
    const b = backend(async () => ({ ...stored, worktree_notes: [note] }));
    const prefs = new Preferences({ ...workspace, notes }, b, vi.fn());
    await prefs.load();
    expect(notes.get({ distro: "Ubuntu", commonDir: "/r/.git" }, "/r-a")).toBe("直す");
    prefs.markLoaded();
    notes.set({ distro: "Ubuntu", commonDir: "/r/.git" }, "/r-a", "レビュー待ち");
    await prefs.flushSave();
    expect(b.save.mock.lastCall?.[0].worktree_notes).toEqual([{ ...note, text: "レビュー待ち" }]);
  });

  it("ピン留めを読み、名前を変えた branch も同じ順で保存する", async () => {
    const pins = new Pins();
    const pin = (name: string, common_dir = "/r/.git") =>
      ({ distro: "Ubuntu", common_dir, kind: "branch", name }) as const;
    const b = backend(async () => ({ ...stored, pins: [pin("a"), pin("a", "/other/.git"), pin("b")] }));
    const prefs = new Preferences({ ...workspace, pins }, b, vi.fn());
    await prefs.load();
    prefs.markLoaded();
    const repo = { distro: "Ubuntu", commonDir: "/r/.git" };
    await pins.renameBranch(repo, "a", "c", async () => {});
    expect(pins.names(repo, "branch")).toEqual(["c", "b"]);
    await prefs.flushSave();
    expect(b.save.mock.lastCall?.[0].pins).toEqual([pin("c"), pin("a", "/other/.git"), pin("b")]);
  });

  it("既定のディストリビューションが要る設定だけ、分かるまで待ってから反映する", async () => {
    const named = { ...stored, repos: [{ distro: "Ubuntu", path: "/r", selected: null }] };
    expect(needsDefaults(named)).toBe(false);
    expect(needsDefaults(stored)).toBe(true);
    expect(needsDefaults({ ...named, repos: [{ distro: "Ubuntu", path: "~", selected: null }] })).toBe(true);
    expect(
      needsDefaults({
        ...named,
        workspaces: [{ name: "", active: 0, layout: null, chief: null, repos: stored.repos }],
      }),
    ).toBe(true);
    expect(needsDefaults({ ...named, terminal_presets: [{ distro: null, path: "/r", presets: [] }] })).toBe(true);

    const load = (settings: AppSettings, defaults: Promise<unknown>) =>
      new Preferences(workspace, { load: async () => settings, save: async () => {} }, () => {}).load(defaults);
    expect(await load(named, new Promise(() => {}))).toBe(named);
    let ready = false;
    await load(
      stored,
      Promise.resolve().then(() => (ready = true)),
    );
    expect(ready).toBe(true);
  });
});
