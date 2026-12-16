import { describe, expect, it, vi } from "vitest";
import type { AppSettings } from "$lib/ipc/settings";
import { Preferences, type SavedWorkspace, type SettingsBackend } from "$lib/state/preferences.svelte";

// 表示言語と明るさは document に書くので、ここでは何もしない
vi.mock("$lib/i18n/i18n.svelte", () => ({ tr: (s: string) => s, getLanguage: () => "ja", setLanguage: vi.fn() }));
vi.mock("$lib/state/theme.svelte", () => ({ getTheme: () => "system", setTheme: vi.fn() }));

const workspace: SavedWorkspace = {
  entries: () => ({ repos: [], active: null, layout: null }),
  sameDistro: (a, b) => a === b,
  defaultDistro: "Ubuntu",
};

const stored: AppSettings = {
  repos: [{ distro: null, path: "/r", selected: null }],
  active: 0,
  language: "ja",
  theme: "dark",
  fetch_interval_min: 0,
  sidebar_mode: "files",
  sidebar_hidden: true,
  sidebar_width: 10,
  diff_mode: "unified",
  agent_cli: "unknown-cli",
  terminal_presets: [],
  layout: null,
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
});
