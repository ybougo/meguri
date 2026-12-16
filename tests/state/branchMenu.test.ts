import { describe, expect, it, vi } from "vitest";
import type { MenuItem } from "$lib/domain/menu";
import type { Branch, RepoStatus, Worktree } from "$lib/ipc/git";
import {
  branchLabel,
  branchMenuItems,
  remoteMenuItems,
  resetToUpstream,
  upstreamLabel,
  worktreeMenuItems,
  type BranchMenuHost,
} from "$lib/state/branchMenu";
import { answerConfirm, confirmRequest } from "$lib/state/confirm.svelte";
import type { Repo } from "$lib/state/repos.svelte";

// 日本語の文言のまま比べる（{0} などは引数で埋める）
vi.mock("$lib/i18n/i18n.svelte", () => ({
  tr: (s: string, ...args: unknown[]) => s.replace(/\{(\d+)\}/g, (_, i: string) => String(args[Number(i)])),
}));

const HEAD = "a".repeat(40);
const UP = "b".repeat(40);

function worktree(over: Partial<Worktree> = {}): Worktree {
  return {
    path: "/r",
    is_main: true,
    detached: false,
    bare: false,
    prunable: false,
    locked: false,
    branch: "main",
    head: HEAD,
    commit: { hash: "aaaaaaa", time: 0, subject: "最初" },
    upstream: { name: "origin/main", ahead: 1, behind: 2, hash: UP },
    dirty: 3,
    filters_off: false,
    ...over,
  };
}

function repo(w: Worktree, over: Partial<Repo> = {}): Repo {
  const status: RepoStatus = {
    kind: "repo",
    common_dir: "/r/.git",
    toplevel: "/r",
    worktrees: [w],
    branches: [],
    remote_branches: [],
    stashes: [
      { hash: "c".repeat(40), time: 0, branch: "main", subject: "WIP on main: x" },
      { hash: "d".repeat(40), time: 0, branch: "feat", subject: "WIP on feat: y" },
    ],
  };
  return {
    id: 1,
    distro: null,
    path: "/r",
    status,
    enclosingRepo: null,
    error: "",
    fetchError: "",
    autoFetchBlocked: false,
    fetchedAt: null,
    fetching: false,
    worktreeOrder: null,
    busy: "",
    selected: "/r",
    groups: [],
    ...over,
  };
}

function host(hasGitKraken = false) {
  return {
    copy: vi.fn<BranchMenuHost["copy"]>(async () => {}),
    runOp: vi.fn(async () => true),
    stashPop: vi.fn(async () => true),
    hasGitKraken,
    openGitKraken: vi.fn(async () => {}),
    reveal: vi.fn(),
  } satisfies BranchMenuHost;
}

const labels = (items: MenuItem[]) => items.map((i) => (i === "separator" ? "-" : i.label));
const find = (items: MenuItem[], prefix: string) => {
  const item = items.find((i) => i !== "separator" && i.label.startsWith(prefix));
  if (!item || item === "separator") throw new Error(`${prefix} がない: ${labels(items).join(", ")}`);
  return item;
};

describe("左の一覧のメニュー", () => {
  it("今いるブランチには pull・reset・stash を出し、ほかのブランチにはコピーだけを出す", () => {
    const w = worktree();
    const repos = host(true);
    const ctx = { repos, repo: repo(w), now: 0 };
    const b: Branch = { name: "main", upstream: w.upstream, upstream_gone: false, commit: w.commit, worktree: "/r" };
    const current = labels(branchMenuItems(ctx, b, w));
    expect(current.slice(0, 2)).toEqual(["pull（2 個取り込む）", "reset（origin/main に合わせる）"]);
    expect(current).toContain("stash（変更 3 件）");
    expect(current.at(-1)).toBe("GitKraken で開く");
    const other = labels(branchMenuItems(ctx, { ...b, name: "feat", worktree: null }, w));
    expect(other.some((l) => l.startsWith("pull") || l.startsWith("stash"))).toBe(false);
  });

  it("stash pop は、その worktree のブランチの stash を渡す", () => {
    const w = worktree();
    const repos = host();
    const ctx = { repos, repo: repo(w), now: 0 };
    find(worktreeMenuItems(ctx, { path: "/r", wt: w, missing: false }), "stash pop").action();
    expect(repos.stashPop).toHaveBeenCalledWith(1, "/r", expect.objectContaining({ branch: "main" }));
  });

  it("操作の途中や、上流のコミットが分からないときは pull・reset を押せない", () => {
    const w = worktree({ upstream: { name: "origin/main", ahead: 0, behind: 0, hash: null } });
    const items = worktreeMenuItems({ repos: host(), repo: repo(w), now: 0 }, { path: "/r", wt: w, missing: false });
    expect(find(items, "reset")).toMatchObject({ disabled: true });
    const busy = worktreeMenuItems(
      { repos: host(), repo: repo(worktree(), { busy: "pull" }), now: 0 },
      { path: "/r", wt: worktree(), missing: false },
    );
    expect(find(busy, "pull")).toMatchObject({ disabled: true });
  });

  it("一覧から消えた worktree には stash・エクスプローラーを出さない", () => {
    const items = labels(
      worktreeMenuItems(
        { repos: host(true), repo: repo(worktree()), now: 0 },
        { path: "/old", wt: null, missing: true },
      ),
    );
    expect(items).toEqual(["パスをコピー"]);
  });

  it("remote のブランチは remote 名なしと remote 名つきの名前をコピーできる", () => {
    const repos = host();
    const ctx = { repos, repo: repo(worktree()), now: 0 };
    const items = remoteMenuItems(ctx, { name: "origin/feat/x", remote: "origin", branch: "feat/x", commit: null });
    find(items, "ブランチ名をコピー").action();
    find(items, "remote 名つき").action();
    expect(repos.copy.mock.calls.map((c) => c[0])).toEqual(["feat/x", "origin/feat/x"]);
  });

  it("reset は確認したときのブランチ・HEAD・上流のコミットを渡し、キャンセルなら動かさない", async () => {
    const w = worktree();
    const repos = host();
    const ctx = { repos, repo: repo(w), now: 0 };
    const cancelled = resetToUpstream(ctx, "/r", "main", w, w.upstream!);
    expect(confirmRequest()?.message).toContain("push していないコミット 1 個");
    answerConfirm(false);
    await cancelled;
    expect(repos.runOp).not.toHaveBeenCalled();

    const done = resetToUpstream(ctx, "/r", "main", w, w.upstream!);
    answerConfirm(true);
    await done;
    expect(repos.runOp).toHaveBeenCalledWith(
      1,
      "/r",
      { op: "reset_to_upstream", branch: "main", head: HEAD, upstream: UP },
      "reset",
    );
  });

  it("名前の表示", () => {
    expect(upstreamLabel("feat/x", "origin/feat/x")).toBe("origin");
    expect(upstreamLabel("feat/x", "origin/other")).toBe("origin/other");
    const detached = worktree({ branch: null, detached: true });
    expect(branchLabel({ path: "/r", wt: detached, missing: false })).toBe("(detached) aaaaaaa");
    expect(branchLabel({ path: "/home/me/folder/", wt: null, missing: false })).toBe("folder");
  });
});
