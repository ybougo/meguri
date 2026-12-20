import { describe, expect, it, vi } from "vitest";
import type { MenuItem } from "$lib/domain/menu";
import type { Branch, RepoStatus, Worktree } from "$lib/ipc/git";
import {
  askCleanUp,
  cleanupMarks,
  branchLabel,
  branchMenuItems,
  openBranch,
  openRemote,
  remoteMenuItems,
  resetToUpstream,
  upstreamLabel,
  worktreeMenuItems,
  type BranchMenuHost,
} from "$lib/state/branchMenu";
import { answerConfirm, confirmRequest } from "$lib/state/confirm.svelte";
import type { Repo, TermGroup, TermTab } from "$lib/state/repos.svelte";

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
    distro: "",
    toplevel: "/r",
    worktrees: [w],
    branches: [],
    remote_branches: [],
    default_branch: null,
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
    busyPath: null,
    lastOp: null,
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
    group: vi.fn<BranchMenuHost["group"]>(() => undefined),
    closeTerminal: vi.fn(),
    noteOf: vi.fn<BranchMenuHost["noteOf"]>(() => ""),
    noteRepo: vi.fn<BranchMenuHost["noteRepo"]>(() => null),
    setNote: vi.fn(),
    askToCleanUp: vi.fn(async () => {}),
    distroName: vi.fn(() => "Ubuntu"),
    switchBranch: vi.fn(async () => {}),
    trackBranch: vi.fn(async () => {}),
    notify: vi.fn(),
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
    const b: Branch = {
      name: "main",
      upstream: w.upstream,
      upstream_gone: false,
      commit: w.commit,
      worktree: "/r",
      merged: false,
      remote_gone: false,
    };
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

  it("一覧から消えた worktree には stash・エクスプローラーを出さず、残ったターミナルをまとめて閉じる項目を出す", () => {
    const repos = host(true);
    const terms = [
      { id: 1, exited: true },
      { id: 2, exited: true },
    ] as TermTab[];
    repos.group.mockReturnValue({ path: "/old", terms, activeTermId: null } as TermGroup);
    const items = worktreeMenuItems(
      { repos, repo: repo(worktree()), now: 0 },
      { path: "/old", wt: null, missing: true },
    );
    expect(labels(items)).toEqual(["パスをコピー", "ターミナルを閉じて一覧から外す"]);
    // 動いていなければ確認を出さずに閉じる
    find(items, "ターミナルを閉じて").action();
    expect(repos.closeTerminal.mock.calls).toEqual([[1], [2]]);
  });

  it("フォルダだけ消えて prunable になった worktree には、git の操作とエクスプローラーを出さず、ターミナルだけを閉じる項目を出す", () => {
    const repos = host(true);
    const w = worktree({ prunable: true });
    const ctx = { repos, repo: repo(w), now: 0 };
    const item = { path: "/r", wt: w, missing: false };
    const none = labels(worktreeMenuItems(ctx, item));
    expect(none.some((l) => /^(pull|reset|stash|エクスプローラー|GitKraken|ターミナル)/.test(l))).toBe(false);

    repos.group.mockReturnValue({ path: "/r", terms: [{ id: 7, exited: true }], activeTermId: null } as TermGroup);
    const items = worktreeMenuItems(ctx, item);
    find(items, "ターミナルを閉じる").action();
    expect(repos.closeTerminal.mock.calls).toEqual([[7]]);
  });

  it("git のないフォルダは、ターミナルがあってもエクスプローラーで開ける", () => {
    const repos = host();
    repos.group.mockReturnValue({ path: "/f", terms: [{ id: 1, exited: false }], activeTermId: null } as TermGroup);
    const items = labels(
      worktreeMenuItems({ repos, repo: repo(worktree()), now: 0 }, { path: "/f", wt: null, missing: false }),
    );
    expect(items).toContain("エクスプローラーで開く");
    expect(items.some((l) => l.startsWith("ターミナルを閉じる"))).toBe(false);
  });

  it("remote のブランチは remote 名なしと remote 名つきの名前をコピーできる", () => {
    const repos = host();
    const ctx = { repos, repo: repo(worktree()), now: 0 };
    const items = remoteMenuItems(ctx, { name: "origin/feat/x", remote: "origin", branch: "feat/x", commit: null });
    find(items, "ブランチ名をコピー").action();
    find(items, "remote 名つき").action();
    expect(repos.copy.mock.calls.map((c) => c[0])).toEqual(["feat/x", "origin/feat/x"]);
  });

  it("branch を押すと、使っていないものは確認してから切り替え、worktree で使っているものは確認せずに移る", async () => {
    const w = worktree();
    const repos = host();
    const ctx = { repos, repo: repo(w), now: 0 };
    const b: Branch = {
      name: "feat",
      upstream: null,
      upstream_gone: false,
      commit: null,
      worktree: null,
      merged: false,
      remote_gone: false,
    };
    const cancelled = openBranch(ctx, b, w);
    expect(confirmRequest()?.message).toContain("「feat」に切り替えますか？");
    expect(confirmRequest()?.message).toContain("未コミットの変更が 3 件");
    expect(confirmRequest()?.danger).toBe(false);
    answerConfirm(false);
    await cancelled;
    expect(repos.switchBranch).not.toHaveBeenCalled();

    const done = openBranch(ctx, b, w);
    answerConfirm(true);
    await done;
    expect(repos.switchBranch).toHaveBeenCalledWith(1, "feat");

    repos.switchBranch.mockClear();
    await openBranch(ctx, { ...b, worktree: "/wt" }, w);
    expect(repos.switchBranch).toHaveBeenCalledWith(1, "feat");
    await openBranch(ctx, { ...b, name: "main" }, w);
    expect(repos.switchBranch).toHaveBeenCalledTimes(1);
  });

  it("remote only の branch を押すと、確認してから追跡する branch を作って切り替える", async () => {
    const repos = host();
    const w = worktree({ dirty: 0 });
    const ctx = { repos, repo: repo(w), now: 0 };
    const done = openRemote(ctx, { name: "origin/x", remote: "origin", branch: "x", commit: null }, w);
    expect(confirmRequest()?.message).toContain("origin/x を追跡する branch");
    expect(confirmRequest()?.message).not.toContain("未コミット");
    answerConfirm(true);
    await done;
    expect(repos.trackBranch).toHaveBeenCalledWith(1, "origin/x");
  });

  it("確かめている間に選んでいる worktree が変わったら、切り替えない", async () => {
    const repos = host();
    const w = worktree();
    const r = repo(w);
    const ctx = { repos, repo: r, now: 0 };
    const done = openRemote(ctx, { name: "origin/x", remote: "origin", branch: "x", commit: null }, w);
    r.selected = "/other";
    answerConfirm(true);
    await done;
    expect(repos.trackBranch).not.toHaveBeenCalled();
    expect(repos.notify).toHaveBeenCalled();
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

  it("フォルダが消えて prunable になった worktree でも、git の一覧にあればメモを書き直せる", () => {
    const w = worktree({ prunable: true });
    const items = labels(
      worktreeMenuItems({ repos: host(), repo: repo(w), now: 0 }, { path: "/r", wt: w, missing: false }),
    );
    expect(items).toContain("メモを書く…");
    expect(items.some((l) => l.startsWith("stash"))).toBe(false);
    const gone = labels(
      worktreeMenuItems({ repos: host(), repo: repo(w), now: 0 }, { path: "/r", wt: null, missing: true }),
    );
    expect(gone).not.toContain("メモを書く…");
  });

  it("メインでない worktree には片付けを頼む項目を出し、マージ済み・上流が消えた印を添える", async () => {
    const w = worktree({ path: "/r-x", is_main: false, branch: "feat" });
    const r = repo(w);
    if (r.status?.kind === "repo") {
      r.status.branches = [
        {
          name: "feat",
          upstream: null,
          upstream_gone: true,
          commit: null,
          worktree: "/r-x",
          merged: true,
          remote_gone: true,
        },
      ];
    }
    expect(cleanupMarks(r, "feat")).toEqual({ merged: true, gone: true });
    const repos = host();
    const onagentcli = vi.fn();
    const items = worktreeMenuItems(
      { repos, repo: r, now: 0, agentCli: "codex", onagentcli },
      { path: "/r-x", wt: w, missing: false },
    );
    const item = find(items, "片付けを AI に頼む");
    expect(item).toMatchObject({ danger: true, hint: "マージ済み" });
    // 頼む CLI を選んで確かめてから頼み、選んだ CLI を覚える
    item.action();
    const request = confirmRequest();
    expect(request?.choices).toEqual({
      label: "頼む AI",
      options: ["claude", "codex", "copilot", "opencode", "agy"],
      value: "codex",
    });
    request!.choices!.value = "copilot";
    answerConfirm(true);
    await vi.waitFor(() =>
      expect(repos.askToCleanUp).toHaveBeenCalledWith(
        1,
        { path: "/r-x", branch: "feat", head: w.head, detached: false, distro: "Ubuntu", commonDir: "/r/.git" },
        "copilot",
      ),
    );
    expect(onagentcli).toHaveBeenCalledWith("copilot");

    // メインの worktree と、CLI が分からないときは出さない
    const main = worktree();
    expect(
      labels(
        worktreeMenuItems(
          { repos, repo: repo(main), now: 0, agentCli: "codex" },
          { path: "/r", wt: main, missing: false },
        ),
      ),
    ).not.toContain("片付けを AI に頼む…");
    expect(
      labels(worktreeMenuItems({ repos, repo: r, now: 0 }, { path: "/r-x", wt: w, missing: false })),
    ).not.toContain("片付けを AI に頼む…");
  });

  it("動いているターミナルがある worktree の片付けは、確かめてから頼む", async () => {
    const w = worktree({ path: "/r-x", is_main: false, branch: "feat" });
    const repos = host();
    repos.group.mockReturnValue({ path: "/r-x", terms: [{ exited: false }], activeTermId: null, seq: 1 } as never);
    const asking = askCleanUp({ repos, repo: repo(w), now: 0, agentCli: "claude" }, w);
    expect(confirmRequest()?.message).toContain("1");
    answerConfirm(false);
    await asking;
    expect(repos.askToCleanUp).not.toHaveBeenCalled();
    const again = askCleanUp({ repos, repo: repo(w), now: 0, agentCli: "claude" }, w);
    answerConfirm(true);
    await again;
    expect(repos.askToCleanUp).toHaveBeenCalledWith(
      1,
      { path: "/r-x", branch: "feat", head: w.head, detached: false, distro: "Ubuntu", commonDir: "/r/.git" },
      "claude",
    );
  });

  it("locked の worktree には片付けの項目を出さず、裏のワークスペースのターミナルも数えて確かめる", async () => {
    const locked = worktree({ path: "/r-x", is_main: false, branch: "feat", locked: true });
    const repos = host();
    const items = labels(
      worktreeMenuItems(
        { repos, repo: repo(locked), now: 0, agentCli: "codex" },
        { path: "/r-x", wt: locked, missing: false },
      ),
    );
    expect(items).not.toContain("片付けを AI に頼む…");
    const w = worktree({ path: "/r-x", is_main: false, branch: "feat" });
    const asking = askCleanUp({ repos, repo: repo(w), now: 0, agentCli: "claude", countRunning: () => 2 }, w);
    expect(confirmRequest()?.message).toContain("2");
    answerConfirm(false);
    await asking;
    expect(repos.askToCleanUp).not.toHaveBeenCalled();
  });

  it("linked worktree から開いた bare のリポジトリでは、開いた worktree に片付けの項目を出さない", () => {
    const w = worktree({ path: "/r", is_main: false, branch: "feat" });
    const items = labels(
      worktreeMenuItems(
        { repos: host(), repo: repo(w), now: 0, agentCli: "codex" },
        { path: "/r", wt: w, missing: false },
      ),
    );
    expect(items).not.toContain("片付けを AI に頼む…");
  });
});
