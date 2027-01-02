import { describe, expect, it } from "vitest";
import { Pins } from "$lib/state/repos.svelte";

const REPO = { distro: "Ubuntu", commonDir: "/r/.git" };

describe("ピン留め", () => {
  it("消えたか確かめている名前に、ほかの branch の名前を変えて移したら、変える前の一覧では消さない", async () => {
    const pins = new Pins();
    pins.toggle(REPO, "branch", "a");
    pins.toggle(REPO, "branch", "b");
    const before = { worktree: ["/r"], branch: ["main", "b"] };
    expect(pins.sync(REPO, before, 1, 1)).toBe(true);
    await pins.renameBranch(REPO, "b", "a", async () => {});
    expect(pins.names(REPO, "branch")).toEqual(["a"]);
    expect(pins.sync(REPO, before, 2, 2)).toBe(true);
    pins.sync(REPO, { worktree: ["/r"], branch: ["main", "a"] }, 3, 3);
    expect(pins.names(REPO, "branch")).toEqual(["a"]);
  });

  it("名前を変えている間に外したピン留めは戻さず、付けたものは引き継ぎ、失敗したら前の名前のまま残す", async () => {
    const pins = new Pins();
    pins.toggle(REPO, "branch", "a");
    await pins.renameBranch(REPO, "a", "b", async () => pins.toggle(REPO, "branch", "a"));
    expect(pins.names(REPO, "branch")).toEqual([]);
    await pins.renameBranch(REPO, "b", "c", async () => pins.toggle(REPO, "branch", "b"));
    expect(pins.names(REPO, "branch")).toEqual(["c"]);
    await expect(pins.renameBranch(REPO, "c", "d", () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(pins.names(REPO, "branch")).toEqual(["c"]);
  });
});
