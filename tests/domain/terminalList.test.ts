import { describe, expect, it, vi } from "vitest";
import { groupTerminals, keepSelection, outputAge, rankTerminals, type TerminalEntry } from "$lib/domain/terminalList";

vi.mock("$lib/i18n/i18n.svelte", () => ({
  tr: (s: string, ...v: unknown[]) => s.replace(/\{(\d+)\}/g, (_, i) => String(v[Number(i)])),
}));

const entry = (text: string, part: Partial<TerminalEntry> = {}): TerminalEntry => ({
  text,
  status: null,
  lastOutput: null,
  exited: false,
  ...part,
});

describe("ターミナルの一覧", () => {
  it("急ぎの状態を先に、同じ状態の中は最後に出力があった新しい順に並べ、終わったものは末尾に回す", () => {
    const list = [
      entry("idle-old", { lastOutput: 1 }),
      entry("exited", { exited: true, lastOutput: 100 }),
      entry("working", { status: { state: "working", kind: null, app: null }, lastOutput: 5 }),
      entry("idle-new", { status: { state: "idle", kind: null, app: null }, lastOutput: 50 }),
      entry("blocked", { status: { state: "blocked", kind: "permission", app: null }, lastOutput: 2 }),
      entry("done", { status: { state: "done", kind: null, app: null } }),
      entry("error", { status: { state: "error", kind: null, app: null } }),
    ];
    expect(rankTerminals(list, "").map((e) => e.text)).toEqual([
      "blocked",
      "error",
      "done",
      "working",
      "idle-new",
      "idle-old",
      "exited",
    ]);
  });

  it("空白で区切った語をどれも含むもの（大文字と小文字は区別しない）だけを残す", () => {
    const list = [entry("app › feat/Login › claude"), entry("app › main › bash"), entry("web › feat/login › bash")];
    expect(rankTerminals(list, "LOGIN  bash").map((e) => e.text)).toEqual(["web › feat/login › bash"]);
    expect(rankTerminals(list, "app").map((e) => e.text)).toEqual(["app › feat/Login › claude", "app › main › bash"]);
  });

  it("最後に出力があってからの時間を出す", () => {
    expect(outputAge(null, 0)).toBe("出力なし");
    expect(outputAge(10_000, 15_500)).toBe("5秒前");
    expect(outputAge(0, 125_000)).toBe("2分前");
    expect(outputAge(0, 3 * 3_600_000)).toBe("3時間前");
    expect(outputAge(0, 2 * 86_400_000)).toBe("2日前");
  });

  it("並びが入れ替わっても選んだ ID を持ち続け、なくなったら先頭を選ぶ", () => {
    expect(keepSelection([3, 1, 2], null)).toBe(3);
    expect(keepSelection([2, 3, 1], 3)).toBe(3);
    expect(keepSelection([2, 1], 3)).toBe(2);
    expect(keepSelection([], 3)).toBeNull();
  });

  it("プロジェクトごとにまとめ、いちばん急ぎのターミナルがあるものから並べる", () => {
    const ranked = [
      { id: 1, repo: "b" },
      { id: 2, repo: "a" },
      { id: 3, repo: "b" },
      { id: 4, repo: "c" },
      { id: 5, repo: "a" },
    ];
    const groups = groupTerminals(
      ranked,
      (e) => e.repo,
      (e) => e.repo.toUpperCase(),
    );
    expect(groups.map((g) => [g.title, g.entries.map((e) => e.id)])).toEqual([
      ["B", [1, 3]],
      ["A", [2, 5]],
      ["C", [4]],
    ]);
  });
});
