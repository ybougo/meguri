import { describe, expect, it, vi } from "vitest";
import type { MenuItem } from "$lib/domain/menu";
import type { Branch, RepoStatus, Worktree } from "$lib/ipc/git";
import {
  askCleanUp,
  cleanupMarks,
  branchLabel,
  branchMenuItems,
  deleteBranch,
  deleteRemoteBranch,
  forcePush,
  renameBranch,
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
    pullRequests: [],
    pullRequestsSeq: 0,
    worktreeOrder: null,
    busy: "",
    busyPath: null,
    results: [],
    selected: "/r",
    groups: [],
    ...over,
  };
}

function host(hasGitKraken = false) {
  return {
    copy: vi.fn<BranchMenuHost["copy"]>(async () => {}),
    runOp: vi.fn<BranchMenuHost["runOp"]>(async () => true),
    stashPop: vi.fn(async () => true),
    hasGitKraken,
    openGitKraken: vi.fn(async () => {}),
    reveal: vi.fn(),
    group: vi.fn<BranchMenuHost["group"]>(() => undefined),
    closeTerminal: vi.fn(),
    hideTerminal: vi.fn(),
    closingStops: vi.fn(() => null),
    noteOf: vi.fn<BranchMenuHost["noteOf"]>(() => ""),
    noteRepo: vi.fn<BranchMenuHost["noteRepo"]>(() => null),
    setNote: vi.fn(),
    pinnedNames: vi.fn<BranchMenuHost["pinnedNames"]>(() => []),
    togglePin: vi.fn(),
    askToCleanUp: vi.fn(async () => {}),
    distroName: vi.fn(() => "Ubuntu"),
    switchBranch: vi.fn(async () => {}),
    trackBranch: vi.fn(async () => {}),
    askToCreatePullRequest: vi.fn<BranchMenuHost["askToCreatePullRequest"]>(async () => true),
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

  it("push は上流がなければ remote に作り、上流のほうが進んでいれば force push も出す", async () => {
    const w = worktree();
    const repos = host();
    const ctx = { repos, repo: repo(w), now: 0 };
    const item = (x: Worktree) => worktreeMenuItems(ctx, { path: "/r", wt: x, missing: false });
    const items = item(w);
    expect(labels(items)).toContain("force push…");
    find(items, "push（1 個送る）").action();
    expect(repos.runOp).toHaveBeenLastCalledWith(1, "/r", { op: "push", branch: "main" }, "push");
    // 上流がなければ作る。force push は出さない
    const none = labels(item(worktree({ upstream: null })));
    expect(none).toContain("push（remote に作る）");
    expect(none).not.toContain("force push…");
    // 上流が進んでいなければ force push は出さない。送るものがなければ push は押せない
    const even = item(worktree({ upstream: { name: "origin/main", ahead: 0, behind: 0, hash: UP } }));
    expect(labels(even)).not.toContain("force push…");
    expect(find(even, "push")).toMatchObject({ disabled: true });
    // detached には出さない
    expect(labels(item(worktree({ branch: null, detached: true }))).some((l) => l.startsWith("push"))).toBe(false);

    // force push は、確認したときの branch と上流のコミットを渡す
    repos.runOp.mockClear();
    const up = w.upstream;
    if (!up) throw new Error();
    const asked = forcePush(ctx, "/r", "main", w, up);
    expect(confirmRequest()?.points).toEqual(["origin/main にしかないコミット 2 個が remote から消えます"]);
    answerConfirm(true);
    await asked;
    expect(repos.runOp).toHaveBeenCalledWith(
      1,
      "/r",
      { op: "force_push", branch: "main", head: HEAD, upstream: UP, upstream_name: "origin/main" },
      "force push",
    );
  });

  /** 取り込み方を選ぶ確認に答える（how を選んで進める）。確認の本文を返す */
  async function chooseHow(how: "merge" | "rebase"): Promise<string> {
    await vi.waitFor(() => expect(confirmRequest()?.choices).toBeTruthy());
    const request = confirmRequest()!;
    request.choices!.value = how;
    answerConfirm(true);
    return request.message;
  }

  it("既定のブランチを取り込む項目は 1 つで、merge か rebase かは押した後に選ぶ", async () => {
    const w = worktree({ branch: "feat", dirty: 0, upstream: { name: "origin/feat", ahead: 0, behind: 0, hash: UP } });
    const repos = host();
    const r = repo(w);
    if (r.status?.kind !== "repo") throw new Error();
    r.status.default_branch = "refs/remotes/origin/main";
    const ctx = { repos, repo: r, now: 0 };
    const items = worktreeMenuItems(ctx, { path: "/r", wt: w, missing: false });
    expect(labels(items).filter((l) => l.endsWith("取り込む…"))).toEqual(["origin/main を取り込む…"]);
    find(items, "origin/main を取り込む…").action();
    // push 済みの branch なので、rebase を選ぶと force push が要ることを書いておく
    expect(await chooseHow("merge")).toContain("force push が要ります");
    await vi.waitFor(() =>
      expect(repos.runOp).toHaveBeenLastCalledWith(
        1,
        "/r",
        { op: "integrate", branch: "feat", onto: "refs/remotes/origin/main", how: "merge" },
        "origin/main の取り込み（merge）",
      ),
    );
    // 選んだ取り込み方を次の既定にする
    find(items, "origin/main を取り込む…").action();
    await vi.waitFor(() => expect(confirmRequest()?.choices?.value).toBe("merge"));
    await chooseHow("rebase");
    await vi.waitFor(() =>
      expect(repos.runOp).toHaveBeenLastCalledWith(
        1,
        "/r",
        { op: "integrate", branch: "feat", onto: "refs/remotes/origin/main", how: "rebase" },
        "origin/main の取り込み（rebase）",
      ),
    );
    find(items, "origin/main を取り込む…").action();
    await vi.waitFor(() => expect(confirmRequest()?.choices?.value).toBe("rebase"));
    answerConfirm(false);
    // 未コミットの変更があれば押せない
    const dirty = worktreeMenuItems(ctx, { path: "/r", wt: { ...w, dirty: 2 }, missing: false });
    expect(find(dirty, "origin/main を取り込む…")).toMatchObject({ disabled: true });
    // 既定のブランチそのもの（main）には出さない
    const main = worktree({ branch: "main", upstream: { name: "origin/main", ahead: 0, behind: 0, hash: UP } });
    const onMain = labels(worktreeMenuItems({ ...ctx, repo: r }, { path: "/r", wt: main, missing: false }));
    expect(onMain.some((l) => l.endsWith("取り込む…"))).toBe(false);
  });

  it("branch モードの右クリックから、その branch を今の branch に取り込める", async () => {
    const w = worktree({ branch: "feat", dirty: 0, upstream: null });
    const repos = host();
    const r = repo(w);
    if (r.status?.kind !== "repo") throw new Error();
    r.status.remote_branches = [
      { name: "origin/topic", remote: "origin", branch: "topic", commit: null, merged: false },
      { name: "origin/other", remote: "origin", branch: "other", commit: null, merged: false },
    ];
    const ctx = { repos, repo: r, now: 0 };
    const b: Branch = {
      name: "topic",
      upstream: null,
      upstream_gone: false,
      commit: null,
      worktree: null,
      merged: false,
      remote_gone: false,
    };
    // 同じ名前の remote の branch（上流がなくても）からも取り込める
    const items = branchMenuItems(ctx, b, w);
    expect(labels(items).filter((l) => l.endsWith("取り込む…"))).toEqual([
      "topic を feat に取り込む…",
      "origin/topic を feat に取り込む…",
    ]);
    // 上流が手元の branch なら、remote の項目は出さない
    const localUp = branchMenuItems(
      ctx,
      { ...b, name: "x", upstream: { name: "main", ahead: 0, behind: 1, hash: null } },
      w,
    );
    expect(labels(localUp).some((l) => l.startsWith("main を"))).toBe(false);
    find(items, "topic を feat に取り込む…").action();
    await chooseHow("merge");
    await vi.waitFor(() =>
      expect(repos.runOp).toHaveBeenLastCalledWith(
        1,
        "/r",
        { op: "integrate", branch: "feat", onto: "refs/heads/topic", how: "merge" },
        "topic の取り込み（merge）",
      ),
    );
    // 上流がなければ、rebase でも force push の注意は書かない
    const rb = { name: "fork/x", remote: "fork", branch: "x", commit: null, merged: false };
    find(remoteMenuItems(ctx, rb), "fork/x を feat に取り込む…").action();
    expect(await chooseHow("rebase")).not.toContain("force push");
    await vi.waitFor(() =>
      expect(repos.runOp).toHaveBeenLastCalledWith(
        1,
        "/r",
        { op: "integrate", branch: "feat", onto: "refs/remotes/fork/x", how: "rebase" },
        "fork/x の取り込み（rebase）",
      ),
    );
    // 今の branch 自身には出さない
    const self = labels(branchMenuItems(ctx, { ...b, name: "feat", worktree: "/r" }, w));
    expect(self.some((l) => l.startsWith("feat を feat"))).toBe(false);
  });

  it("今いる branch の上流が進んでいれば、上流を取り込める", async () => {
    const w = worktree({
      branch: "release",
      dirty: 0,
      upstream: { name: "origin/release", ahead: 1, behind: 2, hash: UP },
    });
    const repos = host();
    const r = repo(w);
    if (r.status?.kind !== "repo") throw new Error();
    r.status.remote_branches = [
      { name: "origin/release", remote: "origin", branch: "release", commit: null, merged: false },
    ];
    const items = worktreeMenuItems({ repos, repo: r, now: 0 }, { path: "/r", wt: w, missing: false });
    // 上流そのものへの rebase は、普通の push で送れるので force push の注意は書かない
    find(items, "origin/release を取り込む…").action();
    expect(await chooseHow("rebase")).not.toContain("force push");
    await vi.waitFor(() =>
      expect(repos.runOp).toHaveBeenLastCalledWith(
        1,
        "/r",
        { op: "integrate", branch: "release", onto: "refs/remotes/origin/release", how: "rebase" },
        "origin/release の取り込み（rebase）",
      ),
    );
    // 既定のブランチを上流にしている main でも、上流の取り込みは出す（1 つだけ）
    r.status.default_branch = "refs/remotes/origin/release";
    const asDefault = labels(worktreeMenuItems({ repos, repo: r, now: 0 }, { path: "/r", wt: w, missing: false }));
    expect(asDefault.filter((l) => l.endsWith("取り込む…"))).toEqual(["origin/release を取り込む…"]);
    // 上流が進んでいなければ出さない
    const even = worktree({ branch: "release", upstream: { name: "origin/release", ahead: 1, behind: 0, hash: UP } });
    const none = labels(worktreeMenuItems({ repos, repo: r, now: 0 }, { path: "/r", wt: even, missing: false }));
    expect(none.some((l) => l.endsWith("取り込む…"))).toBe(false);
  });

  it("PR の作成は、確認したときの branch と HEAD と、既定のブランチの名前を渡して AI に頼む", async () => {
    const w = worktree({ branch: "feat", upstream: { name: "origin/feat", ahead: 0, behind: 0, hash: UP } });
    const repos = host();
    const r = repo(w);
    if (r.status?.kind !== "repo") throw new Error();
    r.status.default_branch = "refs/remotes/origin/main";
    const onagentcli = vi.fn();
    const ctx = { repos, repo: r, now: 0, agentCli: "claude" as const, onagentcli };
    find(worktreeMenuItems(ctx, { path: "/r", wt: w, missing: false }), "PR を作る").action();
    await vi.waitFor(() => expect(confirmRequest()?.message).toContain("main への PR"));
    answerConfirm(true);
    await vi.waitFor(() =>
      expect(repos.askToCreatePullRequest).toHaveBeenCalledWith(
        1,
        "/r",
        { branch: "feat", head: HEAD },
        "main",
        "",
        "claude",
        null,
      ),
    );
    // 上流のない手元の main（既定のブランチと同じ名前）には出さない
    const main = worktree({ branch: "main", upstream: null });
    const onMain = labels(worktreeMenuItems(ctx, { path: "/r", wt: main, missing: false }));
    expect(onMain.some((l) => l.startsWith("PR") || l.includes("取り込む"))).toBe(false);
    // CLI を選べないところ（設定が渡されていない）には出さない
    const none = labels(worktreeMenuItems({ repos, repo: r, now: 0 }, { path: "/r", wt: w, missing: false }));
    expect(none.some((l) => l.startsWith("PR"))).toBe(false);
  });

  it("branch の名前を変える。手元にある名前は止める", async () => {
    const w = worktree();
    const repos = host();
    const r = repo(w);
    if (r.status?.kind !== "repo") throw new Error();
    const b: Branch = {
      name: "feat",
      upstream: null,
      upstream_gone: false,
      commit: null,
      worktree: null,
      merged: false,
      remote_gone: false,
    };
    r.status.branches = [b, { ...b, name: "taken" }];
    const ctx = { repos, repo: r, now: 0 };
    r.status.stashes = [{ hash: "c".repeat(40), time: 0, branch: "feat", subject: "WIP on feat: x" }];
    let asked = renameBranch(ctx, b);
    expect(confirmRequest()?.message).toContain("stash が 1 件あります");
    confirmRequest()!.input = "taken";
    answerConfirm(true);
    await asked;
    expect(repos.notify).toHaveBeenCalledWith(expect.stringContaining("taken"), true);
    expect(repos.runOp).not.toHaveBeenCalled();
    asked = renameBranch(ctx, b);
    confirmRequest()!.input = " feat/renamed ";
    answerConfirm(true);
    await asked;
    expect(repos.runOp).toHaveBeenCalledWith(
      1,
      "/r",
      { op: "rename_branch", branch: "feat", new_name: "feat/renamed" },
      "branch「feat」の名前の変更",
    );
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

  it("手元と remote の branch から、完全な ref 名を作成元にして branch を作るダイアログを開ける", () => {
    const w = worktree();
    const oncreatebranch = vi.fn();
    const oncreateworktree = vi.fn();
    const ctx = { repos: host(), repo: repo(w), now: 0, oncreatebranch, oncreateworktree };
    const b: Branch = {
      name: "main",
      upstream: null,
      upstream_gone: false,
      commit: null,
      worktree: "/r",
      merged: false,
      remote_gone: false,
    };
    // worktree で使っている branch でも branch は作れる（worktree は作れない）
    const used = branchMenuItems(ctx, b, w);
    expect(labels(used).some((l) => l.startsWith("この branch で worktree"))).toBe(false);
    find(used, "ここから branch を作る").action();
    find(
      remoteMenuItems(ctx, { name: "fork/x", remote: "fork", branch: "x", commit: null, merged: false }),
      "ここから branch",
    ).action();
    expect(oncreatebranch.mock.calls).toEqual([
      [ctx.repo, "refs/heads/main"],
      [ctx.repo, "refs/remotes/fork/x"],
    ]);
    // 開く先がなければ出さない
    const none = labels(branchMenuItems({ repos: host(), repo: repo(w), now: 0 }, b, w));
    expect(none.some((l) => l.startsWith("ここから"))).toBe(false);
    expect(none[0]).not.toBe("-");
  });

  it("使っていない branch は、確認したときのコミットを渡して消し、remote も消すときは先に remote を消す", async () => {
    const w = worktree();
    const repos = host();
    const r = repo(w);
    if (r.status?.kind !== "repo") throw new Error();
    const up = {
      name: "origin/feat",
      remote: "origin",
      branch: "feat",
      commit: { hash: "1234567", time: 0, subject: "" },
      merged: false,
    };
    r.status.remote_branches = [up];
    const ctx = { repos, repo: r, now: 0 };
    const b: Branch = {
      name: "feat",
      upstream: { name: "origin/feat", ahead: 2, behind: 0, hash: null },
      upstream_gone: false,
      commit: { hash: "abcdef1", time: 0, subject: "" },
      worktree: null,
      merged: false,
      remote_gone: false,
    };
    const items = labels(branchMenuItems(ctx, b, w));
    expect(items).toContain("branch を削除…");
    expect(items).toContain("branch と origin/feat を削除…");
    // worktree で使っている branch には出さない
    expect(labels(branchMenuItems(ctx, { ...b, worktree: "/wt" }, w))).not.toContain("branch を削除…");

    const cancelled = deleteBranch(ctx, b, up);
    expect(confirmRequest()?.points.join("\n")).toContain("push していないコミットが 2 個あります");
    expect(confirmRequest()?.points.join("\n")).toContain("merge していないかもしれません");
    answerConfirm(false);
    await cancelled;
    expect(repos.runOp).not.toHaveBeenCalled();

    const done = deleteBranch(ctx, b, up);
    answerConfirm(true);
    await done;
    expect(repos.runOp.mock.calls.map((c) => c[2])).toEqual([
      {
        op: "delete_branch",
        branch: "feat",
        commit: "abcdef1",
        remote: { remote: "origin", branch: "feat", commit: "1234567" },
      },
    ]);

    // remote の欄からは remote だけを消す
    repos.runOp.mockClear();
    const remoteOnly = deleteRemoteBranch(ctx, up);
    expect(confirmRequest()?.points.join("\n")).toContain("merge していないかもしれません");
    answerConfirm(true);
    await remoteOnly;
    expect(repos.runOp.mock.calls.map((c) => c[2])).toEqual([
      { op: "delete_remote_branch", remote: "origin", branch: "feat", commit: "1234567" },
    ]);
  });

  it("既定のブランチと同じコミットを指す branch には、merge していない注意を出さない", async () => {
    const w = worktree();
    const r = repo(w);
    if (r.status?.kind !== "repo") throw new Error();
    const tip = { hash: "abcdef1", time: 0, subject: "" };
    r.status.default_branch = "refs/remotes/origin/main";
    r.status.remote_branches = [{ name: "origin/main", remote: "origin", branch: "main", commit: tip, merged: false }];
    const b: Branch = {
      name: "copy",
      upstream: null,
      upstream_gone: false,
      commit: tip,
      worktree: null,
      merged: false,
      remote_gone: false,
    };
    const asked = deleteBranch({ repos: host(), repo: r, now: 0 }, b, null);
    expect(confirmRequest()?.points).toEqual([]);
    answerConfirm(false);
    await asked;
  });

  it("remote のブランチは remote 名なしと remote 名つきの名前をコピーできる", () => {
    const repos = host();
    const ctx = { repos, repo: repo(worktree()), now: 0 };
    const items = remoteMenuItems(ctx, {
      name: "origin/feat/x",
      remote: "origin",
      branch: "feat/x",
      commit: null,
      merged: false,
    });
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
    const done = openRemote(ctx, { name: "origin/x", remote: "origin", branch: "x", commit: null, merged: false }, w);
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
    const done = openRemote(ctx, { name: "origin/x", remote: "origin", branch: "x", commit: null, merged: false }, w);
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
    expect(confirmRequest()?.points).toContain("push していないコミット 1 個");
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
    expect(branchLabel({ path: "/home/me/r-review", wt: detached, missing: false })).toBe("r-review");
    expect(branchLabel({ path: "/home/me/folder/", wt: null, missing: false })).toBe("folder");
  });

  it("ピン留めは、メインの worktree と、リポジトリが分からないときには出さない", () => {
    const repos = host();
    const linked = worktree({ path: "/r-x", is_main: false });
    const items = (w: Worktree) =>
      labels(worktreeMenuItems({ repos, repo: repo(w), now: 0 }, { path: w.path, wt: w, missing: false }));
    expect(items(linked)).not.toContain("ピン留めする");
    repos.noteRepo.mockReturnValue({ distro: "Ubuntu", commonDir: "/r/.git" });
    expect(items(linked)).toContain("ピン留めする");
    expect(items(worktree())).not.toContain("ピン留めする");
    repos.pinnedNames.mockReturnValue(["/r-x"]);
    expect(items(linked)).toContain("ピン留めを外す");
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
