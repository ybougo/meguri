import { describe, expect, it } from "vitest";
import { filterCommands, type PaletteCommand } from "$lib/domain/commands";
import { matchShortcut, SHORTCUT_KEYS } from "$lib/domain/shortcuts";

const command = (id: string, group: string, label: string, extra: Partial<PaletteCommand> = {}): PaletteCommand => ({
  id,
  group,
  label,
  run: () => {},
  ...extra,
});

describe("コマンドの一覧", () => {
  const all = [
    command("a", "worktree: main", "pull", { hint: "git pull --ff-only" }),
    command("b", "区画", "最大化", { keys: "Ctrl+Shift+Z" }),
    command("c", "操作", "新しいターミナル", { keys: "Ctrl+Shift+T" }),
  ];

  it("語をすべて含むものを、並びのまま残す（まとまり・補足・キーでも探せる）", () => {
    expect(filterCommands(all, "").map((c) => c.id)).toEqual(["a", "b", "c"]);
    expect(filterCommands(all, "MAIN ff").map((c) => c.id)).toEqual(["a"]);
    expect(filterCommands(all, "ctrl+shift").map((c) => c.id)).toEqual(["b", "c"]);
    expect(filterCommands(all, "区画 新しい")).toEqual([]);
  });

  it("Ctrl+Shift+P でコマンドの一覧、Ctrl+P でファイルを開く", () => {
    const key = (k: string, shiftKey: boolean) =>
      ({ type: "keydown", key: k, ctrlKey: true, shiftKey, altKey: false, metaKey: false }) as KeyboardEvent;
    expect(matchShortcut(key("P", true))).toBe("commandPalette");
    expect(matchShortcut(key("p", false))).toBe("quickOpen");
    expect(SHORTCUT_KEYS.commandPalette).toBe("Ctrl+Shift+P");
  });
});
