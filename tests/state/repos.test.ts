import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentTargets, sendToAgent } from "$lib/state/agentRequests";
import type { RepoStatus } from "$lib/ipc/git";
import { answerConfirm, askConfirm, confirmRequest } from "$lib/state/confirm.svelte";
import { drag } from "$lib/state/drag.svelte";
import { HoverHold } from "$lib/state/hoverHold.svelte";
import { closePanes } from "$lib/state/closing";
import { exitedOnlyPanes } from "$lib/state/paneMenu";
import { paneIds } from "$lib/domain/layout";
import {
  changedWorktrees,
  pullRequestOf,
  gitMissingText,
  opMark,
  Repos,
  worktreeItems,
  type Repo,
  type WorkspaceBackend,
} from "$lib/state/repos.svelte";

type ReposT = Repos;

/** バックエンドの代わり。どのフォルダも git でないフォルダとして返す */
function fakeBackend(): WorkspaceBackend {
  return {
    chief: {
      open: vi.fn(async () => ({ dir: "/tmp/meguri-chief/x", script: "/h/chief.sh", safe: "/h/safe" })),
      poll: vi.fn(() => new Promise<never>(() => {})),
      write: vi.fn(async () => {}),
      load: vi.fn(async () => ""),
      usage: vi.fn<WorkspaceBackend["chief"]["usage"]>(async () => []),
      close: vi.fn(async () => {}),
    },
    repoStatus: vi.fn(async (): Promise<RepoStatus> => ({ kind: "not_git" })),
    repoFetch: vi.fn(async () => true),
    repoPullRequests: vi.fn<WorkspaceBackend["repoPullRequests"]>(async () => null),
    repoOp: vi.fn(async () => ""),
    openInGitKraken: vi.fn(async () => {}),
    gitChanges: vi.fn(async () => []),
    gitPrepareDiscard: vi.fn(async (_d, _w, changes) => changes.map(() => "")),
    gitDiscard: vi.fn(async (_d, _w, changes) => changes.map(() => null)),
    revealInExplorer: vi.fn(async () => {}),
    writeText: vi.fn(async () => {}),
    alertUnseen: vi.fn(),
    droppedPaths: vi.fn(async (paths: string[]) => ({ text: paths.join(" "), skipped: [], unmounted: [] })),
    pasteImage: vi.fn(async () => null),
  };
}

/** メインの作業ツリーだけを持つリポジトリの状態 */
function repoAt(root: string): RepoStatus {
  return {
    kind: "repo",
    common_dir: `${root}/.git`,
    distro: "",
    toplevel: root,
    worktrees: [
      {
        path: root,
        is_main: true,
        detached: false,
        bare: false,
        prunable: false,
        locked: false,
        branch: "main",
        head: null,
        commit: null,
        upstream: null,
        dirty: 0,
        filters_off: false,
      },
    ],
    branches: [],
    remote_branches: [],
    default_branch: null,
    stashes: [],
  };
}

/** 区画・ターミナル・タブの参照が食い違っていないか（どの操作の後にも成り立つこと） */
function expectConsistent(repos: ReposT) {
  const paneIds = repos.panes.map((p) => p.id).sort();
  const layoutIds: number[] = [];
  const walk = (n: NonNullable<ReposT["layout"]>) =>
    n.kind === "pane" ? layoutIds.push(n.id) : n.children.forEach(walk);
  if (repos.layout) walk(repos.layout);
  expect(layoutIds.sort()).toEqual(paneIds);
  for (const pane of repos.panes) {
    expect(repos.find(pane.repoId)).toBeDefined();
    if (pane.activeDocId != null) expect(pane.docs.some((d) => d.id === pane.activeDocId)).toBe(true);
    if (pane.activeTermId != null) expect(repos.termsIn(pane).some((t) => t.id === pane.activeTermId)).toBe(true);
  }
  for (const repo of repos.list) {
    for (const t of repo.groups.flatMap((g) => g.terms)) {
      if (t.pane != null) expect(repos.pane(t.pane)).toBeDefined();
    }
  }
  if (repos.panes.length > 0) expect(repos.focusedPane).not.toBeNull();
}

describe("リポジトリと区画", () => {
  let repos: ReposT;
  let backend: WorkspaceBackend;
  beforeEach(() => {
    backend = fakeBackend();
    repos = new Repos(backend);
  });

  async function openTwo() {
    await repos.open({ distro: null, path: "/a" });
    await repos.open({ distro: null, path: "/b" });
    const [a, b] = repos.list;
    return { a, b };
  }

  it("git の操作をしている間は、その操作と worktree を覚え、終わったら消して結果を知らせる", async () => {
    const { a } = await openTwo();
    let finish: (out: string) => void = () => {};
    vi.mocked(backend.repoOp).mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const done = repos.runOp(a.id, "/a", { op: "pull" }, "pull");
    expect(a.busy).toBe("pull");
    expect(a.busyPath).toBe("/a");
    expect(opMark(a, "/a")).toMatchObject({ busy: true, failed: false });
    finish("");
    await done;
    expect(a.busy).toBe("");
    expect(a.busyPath).toBeNull();
    expect(repos.notice).toMatchObject({ error: false });
    // 終わった後もしばらくは、その worktree の行に結果を出す
    expect(opMark(a, "/a")).toEqual({ text: "✓ pull", busy: false, failed: false });
    expect(opMark(a, "/b")).toBeNull();
    // 別の worktree の操作が続けて終わっても、先の結果は残す
    vi.mocked(backend.repoOp).mockRejectedValueOnce(new Error("no"));
    await repos.runOp(a.id, "/a-x", { op: "pull" }, "pull");
    expect(opMark(a, "/a")).toEqual({ text: "✓ pull", busy: false, failed: false });
    expect(opMark(a, "/a-x")?.failed).toBe(true);
  });

  it("クリップボードの画像は、ターミナルのディストリビューションに置いた文を返し、置けなければ知らせて空にする", async () => {
    const { a } = await openTwo();
    const term = repos.group(a, "/a")!.terms[0];
    repos.setTermDistro(a.id, "/a", term.id, "Debian");
    vi.mocked(backend.pasteImage).mockResolvedValueOnce("/tmp/meguri-paste/paste-1.png ");
    expect(await repos.clipboardImage(term.id)).toBe("/tmp/meguri-paste/paste-1.png ");
    expect(backend.pasteImage).toHaveBeenCalledWith("Debian");
    expect(await repos.clipboardImage(term.id)).toBeNull();
    vi.mocked(backend.pasteImage).mockRejectedValueOnce(new Error("no"));
    expect(await repos.clipboardImage(term.id)).toBe("");
    expect(repos.notice).toMatchObject({ error: true });
  });

  it("アプリで保存したら、保存した回数を増やし、状態を取り直す", async () => {
    const { a } = await openTwo();
    vi.mocked(backend.repoStatus).mockClear();
    const before = repos.savedTick;
    // 別のリポジトリ（/b）のファイルを、/a のタブで開いて保存した
    repos.markSaved(a.id, "/b/src/x.ts");
    expect(repos.savedTick).toBe(before + 1);
    await vi.waitFor(() => expect(backend.repoStatus).toHaveBeenCalledTimes(2));
    expect(
      vi
        .mocked(backend.repoStatus)
        .mock.calls.map((c) => c[1])
        .sort(),
    ).toEqual(["/a", "/b"]);
  });

  it("フォルダを開くたびに右に区画を足し、それぞれにターミナルを開く", async () => {
    const { a, b } = await openTwo();
    expect(repos.panes.map((p) => p.repoId)).toEqual([a.id, b.id]);
    for (const p of repos.panes) expect(repos.termsIn(p)).toHaveLength(1);
    expectConsistent(repos);
  });

  it("worktree はメインの作業ツリーを先頭に、ほかは新しいコミットの順に並べる", () => {
    const status = repoAt("/r");
    const [main] = status.kind === "repo" ? status.worktrees : [];
    const wt = (path: string, time: number | null) => ({
      ...main,
      path,
      is_main: false,
      commit: time === null ? null : { hash: "a", time, subject: "x" },
    });
    if (status.kind !== "repo") throw new Error();
    status.worktrees = [
      { ...main, commit: { hash: "a", time: 1, subject: "古い" } },
      wt("/w/aaa", 10),
      wt("/w/bbb", null),
      wt("/w/ccc", 30),
      wt("/w/ddd", 10),
      wt("/w/eee", null),
    ];
    const repo = { path: "/r", status, groups: [] } as unknown as Repo;
    expect(worktreeItems(repo).map((i) => i.path)).toEqual(["/r", "/w/ccc", "/w/aaa", "/w/ddd", "/w/bbb", "/w/eee"]);
  });

  it("worktree の並びを止めている間は、キーで移る順も止めた並びにする", async () => {
    const status = repoAt("/r");
    if (status.kind !== "repo") throw new Error();
    const [main] = status.worktrees;
    const wt = (path: string, time: number) => ({
      ...main,
      path,
      is_main: false,
      commit: { hash: "a", time, subject: "x" },
    });
    status.worktrees = [main, wt("/w/a", 20), wt("/w/b", 10)];
    vi.mocked(backend.repoStatus).mockResolvedValue(status);
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    repos.holdWorktreeOrder(repo.id, true);
    // 止めている間に /w/b でコミットがあり、/w/c が増えた
    status.worktrees = [main, wt("/w/a", 20), wt("/w/b", 30), wt("/w/c", 40)];
    await repos.refresh(repo.id);
    expect(worktreeItems(repo).map((i) => i.path)).toEqual(["/r", "/w/a", "/w/b", "/w/c"]);
    repos.cycleWorktree(1);
    expect(repo.selected).toBe("/w/a");
    repos.holdWorktreeOrder(repo.id, false);
    expect(worktreeItems(repo).map((i) => i.path)).toEqual(["/r", "/w/c", "/w/b", "/w/a"]);
  });

  it("変更のあるほかの worktree を並べ、別の worktree の差分を開いても、選んでいる worktree は変えない", async () => {
    const base = repoAt("/r");
    if (base.kind !== "repo") throw new Error("repo ではない");
    const wt = (path: string, branch: string | null, dirty: number, over: object = {}) => ({
      path,
      branch,
      dirty,
      is_main: path === "/r",
      detached: branch === null,
      bare: false,
      prunable: false,
      locked: false,
      head: "a".repeat(40),
      commit: null,
      upstream: null,
      filters_off: false,
      ...over,
    });
    let worktrees = [
      wt("/r", "main", 0),
      wt("/x", null, 2),
      wt("/y", "clean", 0),
      wt("/z", "z", 1, { prunable: true }),
    ];
    vi.mocked(backend.repoStatus).mockImplementation(async () => ({ ...base, worktrees }));
    await repos.open({ distro: "Ubuntu", path: "/r" });
    const repo = repos.list[0];
    const names = (shown: string) => changedWorktrees(repo, shown).map((w) => [w.name, w.dirty, w.selected]);
    expect(names("/r")).toEqual([
      ["main", 0, true],
      ["x", 2, false],
    ]);
    const change = {
      path: "a.ts",
      orig: null,
      kind: "M",
      staged: false,
      display_only: false,
      submodule: false,
    } as const;
    const terminal = repos.focusedPane!;
    repos.openDiff("/x", change, true);
    expect(repo.selected).toBe("/r");
    // 差分は別の区画に開き、ターミナルに戻っても残る
    expect(repos.focusedPane!.id).not.toBe(terminal.id);
    repos.focusPane(terminal.id);
    expect(repo.selected).toBe("/r");
    expect(repos.panes.flatMap((p) => p.docs)).toMatchObject([{ kind: "diff", worktree: "/x", path: "a.ts" }]);
    // 破棄の確認には、選んでいない worktree の名前を添える
    const pending = repos.discardAll(repo.id, "/x", [change]);
    await vi.waitFor(() => expect(confirmRequest()).not.toBeNull());
    expect(confirmRequest()?.message.split("\n")[0]).toContain("x");
    answerConfirm(false);
    await pending;
    // 見ている worktree は変更がなくなっても残し、ほかになければ出さない
    worktrees = [wt("/r", "main", 3), wt("/x", null, 0)];
    await repos.refresh(repo.id);
    expect(names("/x")).toHaveLength(2);
    expect(names("/r")).toEqual([]);
    // 選んでいる worktree が消えても、変更のあるほかのものは出す
    worktrees = [wt("/r", "main", 0), wt("/x", null, 2)];
    await repos.refresh(repo.id);
    repo.selected = "/gone";
    expect(names("/gone")).toEqual([["x", 2, false]]);
  });

  it("PR は fetch の後に取り、取れなければ前のものを残し、自動 fetch を止めているリポジトリでは自動では取らない", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue(repoAt("/r"));
    await repos.open({ distro: "Ubuntu", path: "/r" });
    const repo = repos.list[0];
    const pr = {
      branch: "main",
      number: 3,
      url: "https://github.com/me/app/pull/3",
      title: "x",
      state: "open",
    } as const;
    vi.mocked(backend.repoPullRequests).mockResolvedValue([pr]);
    await repos.fetch(repo.id, true);
    expect(backend.repoPullRequests).toHaveBeenLastCalledWith("Ubuntu", "/r", true);
    expect(pullRequestOf(repo, "main")).toEqual(pr);
    expect(pullRequestOf(repo, null)).toBeUndefined();
    // 取れない・失敗したときは残す。fetch が失敗しても試す
    vi.mocked(backend.repoPullRequests).mockResolvedValue(null);
    await repos.fetch(repo.id, true);
    vi.mocked(backend.repoPullRequests).mockRejectedValue(new Error("x"));
    vi.mocked(backend.repoFetch).mockRejectedValueOnce(new Error("offline"));
    await repos.fetch(repo.id);
    expect(backend.repoPullRequests).toHaveBeenCalledTimes(3);
    expect(repo.pullRequests).toEqual([pr]);
    vi.mocked(backend.repoFetch).mockResolvedValue(false);
    await repos.fetch(repo.id, true);
    expect(backend.repoPullRequests).toHaveBeenCalledTimes(3);
  });

  it("遅れて返った古い PR の結果や、ほかのワークスペースの取れていない結果で、新しい PR を消さない", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue(repoAt("/r"));
    await repos.open({ distro: "Ubuntu", path: "/r" });
    const repo = repos.list[0];
    const pr = (number: number) =>
      ({ branch: "main", number, url: `https://github.com/me/app/pull/${number}`, title: "x", state: "open" }) as const;
    let late: (prs: ReturnType<typeof pr>[]) => void = () => {};
    vi.mocked(backend.repoPullRequests)
      .mockImplementationOnce(() => new Promise((resolve) => (late = resolve)))
      .mockResolvedValueOnce([pr(2)]);
    const first = repos.fetch(repo.id);
    await vi.waitFor(() => expect(backend.repoPullRequests).toHaveBeenCalledTimes(1));
    await repos.fetch(repo.id);
    late([pr(1)]);
    await first;
    expect(repo.pullRequests).toEqual([pr(2)]);
    const from = { fetchedAt: Date.now() + 1000, autoFetchBlocked: false, fetchError: "" };
    await repos.adoptFetch(repo.id, { ...from, pullRequests: [], pullRequestsSeq: 0 });
    expect(repo.pullRequests).toEqual([pr(2)]);
    const newer = { pullRequests: [pr(3)], pullRequestsSeq: repo.pullRequestsSeq + 1 };
    await repos.adoptFetch(repo.id, { ...from, ...newer });
    expect(repo.pullRequests).toEqual([pr(3)]);
  });

  it("ピン留めした worktree は、メインのすぐ後にピン留めした順で並べ、止めている並びにもすぐ反映する", async () => {
    repos.defaultDistro = "Ubuntu";
    const status = repoAt("/r");
    if (status.kind !== "repo") throw new Error();
    const [main] = status.worktrees;
    const wt = (path: string, time: number) => ({
      ...main,
      path,
      is_main: false,
      commit: { hash: "a", time, subject: "x" },
    });
    status.worktrees = [main, wt("/w/a", 30), wt("/w/b", 20), wt("/w/c", 10)];
    vi.mocked(backend.repoStatus).mockResolvedValue(status);
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    const paths = () => repos.worktreeItems(repo).map((i) => i.path);
    repos.holdWorktreeOrder(repo.id, true);
    repos.togglePin(repo.id, "worktree", "/w/c");
    repos.togglePin(repo.id, "worktree", "/w/b");
    expect(paths()).toEqual(["/r", "/w/c", "/w/b", "/w/a"]);
    repos.holdWorktreeOrder(repo.id, false);
    expect(paths()).toEqual(["/r", "/w/c", "/w/b", "/w/a"]);
    // キーで移る順も同じ
    repos.cycleWorktree(1);
    expect(repo.selected).toBe("/w/c");
    // branch のピン留めとは混ざらない。外すと新しいコミットの順に戻る
    expect(repos.pinnedNames(repo, "branch")).toEqual([]);
    repos.togglePin(repo.id, "worktree", "/w/c");
    expect(paths()).toEqual(["/r", "/w/b", "/w/a", "/w/c"]);
  });

  it("消えた worktree・branch のピン留めは、取り直して確かめてから消し、アプリで名前を変えた branch は引き継ぐ", async () => {
    repos.defaultDistro = "Ubuntu";
    const base = repoAt("/r");
    if (base.kind !== "repo") throw new Error();
    const [main] = base.worktrees;
    const branch = (name: string) => ({
      name,
      upstream: null,
      upstream_gone: false,
      commit: null,
      worktree: null,
      merged: false,
      remote_gone: false,
    });
    const answer = (paths: string[], branches: string[]) =>
      vi.mocked(backend.repoStatus).mockResolvedValue({
        ...base,
        worktrees: [main, ...paths.map((path) => ({ ...main, path, is_main: false }))],
        branches: branches.map(branch),
      });
    answer(["/w/a", "/w/b"], ["main", "x", "y"]);
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    const pins = () => [...repos.pinnedNames(repo, "worktree"), ...repos.pinnedNames(repo, "branch")];
    for (const p of ["/w/a", "/w/b"]) repos.togglePin(repo.id, "worktree", p);
    for (const b of ["x", "y"]) repos.togglePin(repo.id, "branch", b);

    // 1 度だけ欠けた答えでは消さない
    const full = await backend.repoStatus(null, "/r");
    vi.mocked(backend.repoStatus).mockResolvedValueOnce({ ...base, worktrees: [main], branches: [branch("main")] });
    await repos.refresh(repo.id);
    await vi.waitFor(() => expect(repo.status).toEqual(full));
    expect(pins()).toEqual(["/w/a", "/w/b", "x", "y"]);

    // branch の一覧が空（git が出せなかった）なら、branch のピン留めは消さない
    answer(["/w/b"], []);
    await repos.refresh(repo.id);
    await vi.waitFor(() => expect(pins()).toEqual(["/w/b", "x", "y"]));

    answer(["/w/b"], ["main", "z", "y"]);
    await repos.runOp(repo.id, "/r", { op: "rename_branch", branch: "x", new_name: "z" }, "名前の変更");
    await repos.refresh(repo.id);
    expect(pins()).toEqual(["/w/b", "z", "y"]);

    // 名前を変えている間に何度取り直しても、同じ順のまま引き継ぐ
    vi.mocked(backend.repoOp).mockImplementationOnce(async () => {
      answer(["/w/b"], ["main", "w", "y"]);
      for (let i = 0; i < 3; i++) await repos.refresh(repo.id);
      return "";
    });
    answer(["/w/b"], ["main", "z", "y"]);
    await repos.runOp(repo.id, "/r", { op: "rename_branch", branch: "z", new_name: "w" }, "名前の変更");
    expect(pins()).toEqual(["/w/b", "w", "y"]);

    answer(["/w/b"], ["main", "w"]);
    await repos.refresh(repo.id);
    await vi.waitFor(() => expect(pins()).toEqual(["/w/b", "w"]));
    // 同じ名前で作り直しても、ピン留めされていない
    answer(["/w/b"], ["main", "w", "y"]);
    await repos.refresh(repo.id);
    expect(pins()).toEqual(["/w/b", "w"]);
  });

  it("並びを止めていても、キーを打ったら先に並べ直してから worktree を移る", async () => {
    const status = repoAt("/r");
    if (status.kind !== "repo") throw new Error();
    const [main] = status.worktrees;
    const wt = (path: string, time: number) => ({
      ...main,
      path,
      is_main: false,
      commit: { hash: "a", time, subject: "x" },
    });
    status.worktrees = [main, wt("/w/a", 20), wt("/w/b", 10)];
    vi.mocked(backend.repoStatus).mockResolvedValue(status);
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    // WorktreeList と同じつなぎ方: 止めるかは HoverHold、キーで戻ることになったら並びを戻す
    const hold = new HoverHold();
    hold.pointerMove(true, () => true);
    repos.holdWorktreeOrder(repo.id, hold.held);
    status.worktrees = [main, wt("/w/a", 20), wt("/w/b", 30)];
    await repos.refresh(repo.id);
    expect(worktreeItems(repo).map((i) => i.path)).toEqual(["/r", "/w/a", "/w/b"]);
    if (hold.key("ArrowDown")) repos.holdWorktreeOrder(repo.id, false);
    repos.cycleWorktree(1);
    // 画面は新しいコミットの順に並べ直され、移る先もその順の次
    expect(worktreeItems(repo).map((i) => i.path)).toEqual(["/r", "/w/b", "/w/a"]);
    expect(repo.selected).toBe("/w/b");
  });

  it("submodule とアプリで扱えない名前は、確認も破棄もしない", async () => {
    await repos.open({ distro: null, path: "/a" });
    const [repo] = repos.list;
    const base = { orig: null, kind: "M", staged: false, display_only: false, submodule: false } as const;
    for (const change of [
      { ...base, path: "sub", submodule: true },
      { ...base, path: "bad\\xFF.txt", display_only: true },
    ]) {
      expect(await repos.discard(repo.id, "/a", change)).toBeNull();
    }
    expect(confirmRequest()).toBeNull();
    expect(backend.gitPrepareDiscard).not.toHaveBeenCalled();
    expect(backend.gitDiscard).not.toHaveBeenCalled();
  });

  it("破棄は、変更の一覧と同じディストリビューションで、確認したときの状態を使う", async () => {
    repos.defaultDistro = "Ubuntu";
    await repos.open({ distro: null, path: "/a" });
    const [repo] = repos.list;
    vi.mocked(backend.gitPrepareDiscard).mockResolvedValue(["snapshot"]);
    const change = {
      path: "memo.txt",
      orig: null,
      kind: "U",
      staged: false,
      display_only: false,
      submodule: false,
    } as const;
    const pending = repos.discard(repo.id, "/a", change);
    await vi.waitFor(() => expect(confirmRequest()).not.toBeNull());
    // 一覧（gitDistro は repo.distro）と同じく、null なら WSL の既定に任せる
    expect(backend.gitPrepareDiscard).toHaveBeenCalledWith(null, "/a", [change]);
    expect(backend.gitDiscard).not.toHaveBeenCalled();
    repos.defaultDistro = "Debian";
    await vi.waitFor(() => expect(confirmRequest()?.waiting).toBe(false));
    answerConfirm(true);
    expect(await pending).toBeNull();
    expect(backend.gitDiscard).toHaveBeenCalledWith(null, "/a", [change], ["snapshot"]);
  });

  it("複数のファイルは 1 回の確認でまとめて破棄し、状態が変わっていたファイルは飛ばして残りを続ける", async () => {
    await repos.open({ distro: null, path: "/a" });
    const [repo] = repos.list;
    const base = { orig: null, staged: false, display_only: false, submodule: false } as const;
    const changes = [
      { ...base, path: "a.txt", kind: "M" },
      { ...base, path: "sub", kind: "M", submodule: true },
      { ...base, path: "b.txt", kind: "U" },
      { ...base, path: "c.txt", kind: "A" },
    ] as const;
    vi.mocked(backend.gitPrepareDiscard).mockImplementation(async (_d, _w, cs) => cs.map((c) => `snap:${c.path}`));
    vi.mocked(backend.gitDiscard).mockImplementation(async (_d, _w, cs) =>
      cs.map((c) => (c.path === "b.txt" ? new Error("stale") : null)),
    );
    const pending = repos.discardAll(repo.id, "/a", changes);
    await vi.waitFor(() => expect(confirmRequest()).not.toBeNull());
    // submodule は除き、確かめる前にすべての状態を調べておく
    expect(confirmRequest()?.message).toMatch(/\b3\b/);
    expect(confirmRequest()?.details).toEqual(["a.txt", "b.txt", "c.txt"]);
    // 状態を調べ終わるまでは、破棄のボタンを押しても進まない
    expect(confirmRequest()?.waiting).toBe(true);
    answerConfirm(true);
    expect(confirmRequest()).not.toBeNull();
    await vi.waitFor(() => expect(confirmRequest()?.waiting).toBe(false));
    expect(vi.mocked(backend.gitPrepareDiscard).mock.calls.map((c) => c[2].map((x) => x.path))).toEqual([
      ["a.txt", "b.txt", "c.txt"],
    ]);
    answerConfirm(true);
    const failed = await pending;
    expect(vi.mocked(backend.gitDiscard).mock.calls.map((c) => [c[2].map((x) => x.path), c[3]])).toEqual([
      [
        ["a.txt", "b.txt", "c.txt"],
        ["snap:a.txt", "snap:b.txt", "snap:c.txt"],
      ],
    ]);
    expect(failed).toContain("b.txt");
    expect(repo.busy).toBe("");
  });

  it("多いときは分けて破棄し、途中のまとまりが失敗しても残りを続ける", async () => {
    await repos.open({ distro: null, path: "/a" });
    const [repo] = repos.list;
    const changes = Array.from({ length: 45 }, (_, i) => ({
      path: `f${i}.txt`,
      orig: null,
      kind: "M" as const,
      staged: false,
      display_only: false,
      submodule: false,
    }));
    vi.mocked(backend.gitPrepareDiscard).mockImplementation(async (_d, _w, cs) => cs.map((c) => `snap:${c.path}`));
    const busy: string[] = [];
    vi.mocked(backend.gitDiscard).mockImplementation(async (_d, _w, cs) => {
      busy.push(repo.busy);
      if (cs[0].path === "f20.txt") throw new Error("timeout");
      return cs.map(() => null);
    });
    const pending = repos.discardAll(repo.id, "/a", changes);
    await vi.waitFor(() => expect(confirmRequest()?.waiting).toBe(false));
    answerConfirm(true);
    expect(await pending).toContain("f20.txt: Error: timeout");
    const calls = vi.mocked(backend.gitDiscard).mock.calls;
    expect(calls.map((c) => c[2].length)).toEqual([20, 20, 5]);
    // 照合する値は、対象と同じ順で渡す
    for (const c of calls) expect(c[3]).toEqual(c[2].map((x) => `snap:${x.path}`));
    expect(busy.map((b) => /\d+\/45/.exec(b)?.[0])).toEqual(["0/45", "20/45", "40/45"]);
  });

  it("破棄を取りやめた後に状態の調べが失敗しても、次に出した確認を閉じない", async () => {
    await repos.open({ distro: null, path: "/a" });
    const [repo] = repos.list;
    const base = { orig: null, kind: "M", staged: false, display_only: false, submodule: false } as const;
    let fail: (e: Error) => void = () => {};
    vi.mocked(backend.gitPrepareDiscard).mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    const pending = repos.discardAll(repo.id, "/a", [{ ...base, path: "a.txt" }]);
    await vi.waitFor(() => expect(confirmRequest()).not.toBeNull());
    answerConfirm(false);
    const next = askConfirm("次の確認");
    fail(new Error("gone"));
    expect(await pending).toBeNull();
    expect(confirmRequest()?.message).toBe("次の確認");
    answerConfirm(false);
    await next;
    expect(backend.gitDiscard).not.toHaveBeenCalled();
  });

  it("まとめて破棄する前の状態を調べられなければ、確かめずに何も破棄しない", async () => {
    await repos.open({ distro: null, path: "/a" });
    const [repo] = repos.list;
    const base = { orig: null, kind: "M", staged: false, display_only: false, submodule: false } as const;
    vi.mocked(backend.gitPrepareDiscard).mockRejectedValueOnce(new Error("gone"));
    const failed = await repos.discardAll(repo.id, "/a", [
      { ...base, path: "a.txt" },
      { ...base, path: "b.txt" },
    ]);
    expect(failed).toContain("gone");
    expect(confirmRequest()).toBeNull();
    expect(backend.gitDiscard).not.toHaveBeenCalled();
  });

  it("ファイルのタブは同じリポジトリの区画にだけ動かせ、端なら区画を分け、同じファイルがあればそちらを出す", async () => {
    const { a, b } = await openTwo();
    const paneA = repos.panes.find((p) => p.repoId === a.id)!;
    const paneB = repos.panes.find((p) => p.repoId === b.id)!;
    repos.focusPane(paneA.id);
    repos.openFile("/a/x.txt");
    const editor = repos.focusedPane!;
    const doc = editor.docs[0];
    repos.setDocDirty(doc.id, true);
    // 別のリポジトリの区画には落とせない（枠も出さない）
    expect(repos.dropZone(paneB.id, "center", { kind: "doc", docId: doc.id })).toBeNull();
    repos.drop(paneB.id, "center", { kind: "doc", docId: doc.id });
    expect(editor.docs.map((d) => d.id)).toEqual([doc.id]);
    // 真ん中: 同じリポジトリの区画のタブに移す（編集中の印もそのまま）。元のエディタの区画は空になるので閉じる
    repos.drop(paneA.id, "center", { kind: "doc", docId: doc.id });
    expect(paneA.docs.map((d) => d.id)).toEqual([doc.id]);
    expect(paneA.activeDocId).toBe(doc.id);
    expect(paneA.docs[0].dirty).toBe(true);
    expect(repos.panes.includes(editor)).toBe(false);
    expectConsistent(repos);
    // 端: 区画を分けて新しい区画に移す（ターミナルは開かない）
    repos.drop(paneA.id, "right", { kind: "doc", docId: doc.id });
    const created = repos.panes.find((p) => p.docs.some((d) => d.id === doc.id))!;
    expect(created).not.toBe(paneA);
    expect(created.repoId).toBe(a.id);
    expect(repos.termsIn(created)).toHaveLength(0);
    expect(paneA.docs).toHaveLength(0);
    expectConsistent(repos);
    // 同じファイルのタブがある区画に落としたら、端でも分けずに、動かさずにそちらを出す
    paneA.docs.push({ ...doc, id: 9999, dirty: false });
    for (const zone of ["right", "center"] as const) {
      repos.drop(paneA.id, zone, { kind: "doc", docId: doc.id });
      expect(created.docs.map((d) => d.id)).toEqual([doc.id]);
      expect(paneA.activeDocId).toBe(9999);
    }
    expectConsistent(repos);
  });

  it("リポジトリを閉じると一緒に閉じるタブに、その区画にあるほかのリポジトリのタブも含める", async () => {
    const { a, b } = await openTwo();
    // a の区画でファイルを開いて編集する（区画の上にエディタの区画ができる）
    repos.focusPane(repos.panes.find((p) => p.repoId === a.id)!.id);
    repos.openFile("/a/x.txt");
    const editor = repos.focusedPane!;
    const doc = editor.docs[0];
    repos.setDocDirty(doc.id, true);
    // そのエディタの区画に b のタブを落とす → 区画は b を出すが、a のファイルのタブは残る
    repos.drop(editor.id, "center", { kind: "worktree", repoId: b.id, path: "/b" });
    expect(editor.repoId).toBe(b.id);
    expect(editor.docs.map((d) => d.id)).toContain(doc.id);
    expectConsistent(repos);

    // b を閉じると、この区画ごと a のファイルのタブも閉じるので、確認の対象に入っている
    const closing = repos.docsClosedWith(b.id);
    expect(closing.filter((d) => d.dirty).map((d) => d.id)).toEqual([doc.id]);
    repos.closeRepo(b.id);
    expect(repos.panes.flatMap((p) => p.docs).some((d) => d.id === doc.id)).toBe(false);
    expectConsistent(repos);
  });

  it("ほかのリポジトリのファイルは、そのリポジトリのものとして開き、保存して開き直しても変わらない", async () => {
    await repos.open({ distro: "Ubuntu", path: "/u" });
    await repos.open({ distro: "Debian", path: "/d" });
    const [u, d] = repos.list;
    repos.focusPane(repos.panes.find((p) => p.repoId === u.id)!.id);
    // 同じパスでもディストリビューションが違えば別のタブ
    repos.openFile("/repo/same.txt", 1, false);
    const editor = repos.focusedPane!;
    repos.openFile("/repo/same.txt", 2, false, d.id);
    expect(editor.docs.map((x) => [x.repoId, x.path])).toEqual([
      [u.id, "/repo/same.txt"],
      [d.id, "/repo/same.txt"],
    ]);
    expect(editor.activeDocId).toBe(editor.docs[1].id);
    // 同じディストリビューションの同じパスなら、そのタブに移る
    repos.openFile("/repo/same.txt", 3, false, d.id);
    expect(editor.docs).toHaveLength(2);
    expectConsistent(repos);

    const saved = repos.entries();
    const reopened = new Repos(fakeBackend());
    await reopened.restore(saved.repos, saved.active, saved.layout);
    const [ru, rd] = reopened.list;
    const reEditor = reopened.panes.find((p) => p.docs.length > 0)!;
    expect(reEditor.docs.map((x) => [x.repoId, x.path])).toEqual([
      [ru.id, "/repo/same.txt"],
      [rd.id, "/repo/same.txt"],
    ]);
    expect(reEditor.activeDocId).toBe(reEditor.docs[1].id);
    expectConsistent(reopened);

    // ほかのリポジトリのファイルのタブが差分に替わっても（開く前に消していた）、そのリポジトリの差分として開き直す
    const debianDoc = editor.docs[1];
    repos.replaceWithDiff(debianDoc.id, "/d", {
      path: "same.txt",
      orig: null,
      kind: "D",
      staged: false,
      display_only: false,
      submodule: false,
    });
    expect(editor.docs[1]).toMatchObject({ kind: "diff", repoId: d.id });
    const saved2 = repos.entries();
    const again = new Repos(fakeBackend());
    await again.restore(saved2.repos, saved2.active, saved2.layout);
    const diff = again.panes.flatMap((p) => p.docs).find((x) => x.kind === "diff");
    expect(diff?.repoId).toBe(again.list[1].id);
    expectConsistent(again);

    // 全文検索から開くと探した語をタブに渡し、同じファイル・同じ行を開き直しても、その行に移り直す
    const find = { text: "hit", caseSensitive: false, wholeWord: false, regex: false };
    repos.openFile("/repo/found.txt", 5, true, u.id, find);
    const found = repos.focusedPane!.docs.find((x) => x.path === "/repo/found.txt");
    expect(found).toMatchObject({ kind: "file", line: 5, find });
    const before = found?.kind === "file" ? found.reveal : -1;
    repos.openFile("/repo/found.txt", 5, true, u.id, find);
    expect(found?.kind === "file" && found.reveal).toBe(before + 1);
    // ほかから開いたら、探した語は渡さない
    repos.openFile("/repo/found.txt", null, true, u.id);
    expect(found).toMatchObject({ find: null });

    // 閉じたリポジトリのファイルは開かない（既定のディストリビューションの同じパスを開かないように）
    const count = repos.panes.flatMap((p) => p.docs).length;
    repos.openFile("/repo/other.txt", 1, false, 9999);
    expect(repos.panes.flatMap((p) => p.docs)).toHaveLength(count);
  });

  it("区画を分けたり、ターミナルを移したり閉じたりしても、参照は食い違わない", async () => {
    const { a } = await openTwo();
    const first = repos.panes[0];
    repos.splitPane(first.id, "bottom");
    const second = repos.focusedPane!;
    repos.addTerminal(second.id);
    expectConsistent(repos);
    // 区画の最後でないターミナルを最初の区画の右端に落とす
    const term = repos.termsIn(second)[0];
    repos.drop(first.id, "right", { kind: "term", termId: term.id });
    expectConsistent(repos);
    for (const t of a.groups.flatMap((g) => g.terms)) repos.closeTerminal(t.id);
    expectConsistent(repos);
    repos.closeRepo(a.id);
    expectConsistent(repos);
    expect(repos.list).toHaveLength(1);
  });

  it("自動 fetch だけが、外部コマンドの設定のあるリポジトリで通信を止め、手動の fetch は止めない", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue(repoAt("/r"));
    await repos.open({ distro: "Ubuntu", path: "/r" });
    const repo = repos.list[0];
    vi.mocked(backend.repoFetch).mockImplementation(async (_d, _p, auto) => !auto);
    await repos.fetchDue(5);
    expect(backend.repoFetch).toHaveBeenLastCalledWith("Ubuntu", "/r", true);
    expect(repo.autoFetchBlocked).toBe(true);
    expect(repo.fetchError).toBe("");
    await repos.fetch(repo.id);
    expect(backend.repoFetch).toHaveBeenLastCalledWith("Ubuntu", "/r", false);
    expect(repo.autoFetchBlocked).toBe(true);
    // 設定を直せば次の自動 fetch から通信する
    vi.mocked(backend.repoFetch).mockResolvedValue(true);
    repo.fetchedAt = 0;
    await repos.fetchDue(5);
    expect(repo.autoFetchBlocked).toBe(false);
  });

  it("WSL に git がないときは、フォルダ 1 つとして開き、git を入れるコマンドを新しいターミナルで動かせる", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue({ kind: "git_missing", install: "sudo apt install git" });
    await repos.open({ distro: "Ubuntu", path: "/w" });
    const repo = repos.list[0];
    expect(repo.selected).toBe("/w");
    expect(repo.error).toBe("");
    expect(gitMissingText(repo, "Ubuntu")).toContain("Ubuntu");

    await repos.fetch(repo.id);
    expect(backend.repoFetch).not.toHaveBeenCalled();

    repos.installGit(repo.id);
    const terms = repos.termsIn(repos.focusedPane!);
    expect(terms).toHaveLength(2);
    expect(terms[1].command).toBe("sudo apt install git");
    expectConsistent(repos);

    // 入れた後の取り直しで、git がない知らせは消える
    vi.mocked(backend.repoStatus).mockResolvedValue({ kind: "not_git" });
    await repos.refresh(repo.id);
    expect(gitMissingText(repo, "Ubuntu")).toBeNull();
  });

  it("git がない間にサブフォルダを開き、後で git のリポジトリの中と分かったら、フォルダのままにしてリポジトリを別に開ける", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue({ kind: "git_missing", install: null });
    await repos.open({ distro: null, path: "/r/sub" });
    const repo = repos.list[0];
    const [term] = repos.termsIn(repos.focusedPane!);

    vi.mocked(backend.repoStatus).mockResolvedValue(repoAt("/r"));
    await repos.refresh(repo.id);
    // 動いているターミナルを作り直さないよう、パスは動かさない。git の機能は出さない
    expect(repo.path).toBe("/r/sub");
    expect(repo.selected).toBe("/r/sub");
    expect(repo.status?.kind).toBe("not_git");
    expect(repo.enclosingRepo).toBe("/r");
    expect(repos.termsIn(repos.focusedPane!).map((t) => t.id)).toEqual([term.id]);
    expect(repos.focusedPane?.path).toBe("/r/sub");

    await repos.openEnclosingRepo(repo.id);
    expect(repos.list.map((r) => [r.path, r.selected, r.status?.kind])).toEqual([
      ["/r/sub", "/r/sub", "not_git"],
      ["/r", "/r", "repo"],
    ]);
    expectConsistent(repos);

    // 保存して開き直しても、同じ扱いになる
    const saved = repos.entries();
    const reopenedBackend = fakeBackend();
    vi.mocked(reopenedBackend.repoStatus).mockResolvedValue(repoAt("/r"));
    const reopened = new Repos(reopenedBackend);
    await reopened.restore(saved.repos, saved.active, saved.layout);
    expect(reopened.list[0]).toMatchObject({ path: "/r/sub", selected: "/r/sub", enclosingRepo: "/r" });
    expect(reopened.panes.map((p) => p.path)).toEqual(["/r/sub", "/r"]);
    expectConsistent(reopened);
  });

  it("ホームを ~ のまま保存していたら、ホームの絶対パスで開き直す", async () => {
    repos.defaultHome = "/home/me";
    const saved = { root: { pane: { repo: 0, path: "~", terms: 1 } }, focused: 0 } as unknown as Parameters<
      ReposT["restore"]
    >[2];
    await repos.restore([{ distro: null, path: "~", selected: "~" }], 0, saved);
    expect(repos.list[0]).toMatchObject({ path: "/home/me", selected: "/home/me" });
    expect(repos.panes.map((p) => p.path)).toEqual(["/home/me"]);
    expect(backend.repoStatus).toHaveBeenCalledWith(null, "/home/me");
    expectConsistent(repos);
  });

  it(".git の中を開いたとき（作業ツリーのルートがない）は、メインの作業ツリーを選ぶ", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValueOnce({
      kind: "repo",
      common_dir: "/r/.git",
      distro: "",
      toplevel: "",
      worktrees: [
        {
          path: "/r",
          is_main: true,
          detached: false,
          bare: false,
          prunable: false,
          locked: false,
          branch: "main",
          head: null,
          commit: null,
          upstream: null,
          dirty: 0,
          filters_off: false,
        },
      ],
      branches: [],
      remote_branches: [],
      default_branch: null,
      stashes: [],
    });
    await repos.open({ distro: null, path: "/r/.git" });
    expect(repos.list[0].path).toBe("/r");
    expect(repos.list[0].selected).toBe("/r");
    expect(repos.focusedPane?.path).toBe("/r");
  });

  it("開き直すときは区画に出すリポジトリの状態だけを待ち、ほかは裏で取る", async () => {
    let release: () => void = () => {};
    const slow = new Promise<void>((resolve) => (release = resolve));
    backend.repoStatus = vi.fn(async (_d, path): Promise<RepoStatus> => {
      if (path === "/slow") await slow;
      return { kind: "not_git" };
    });
    const saved = {
      root: { pane: { repo: 1, path: "/a", terms: 1, docs: [] } },
      focused: 0,
    } as unknown as Parameters<ReposT["restore"]>[2];
    const entry = (path: string) => ({ distro: "Ubuntu", path, selected: null });
    await repos.restore([entry("/slow"), entry("/a")], 1, saved);
    expect(repos.panes.map((p) => p.path)).toEqual(["/a"]);
    expect(repos.list.map((r) => r.status?.kind)).toEqual([undefined, "not_git"]);
    release();
    await repos.restoredStatus;
    expect(repos.list.map((r) => r.status?.kind)).toEqual(["not_git", "not_git"]);
  });

  it.each([
    ["選んだ", "そのまま", ["/a", "/slow"]],
    ["区画に落とした", "そのまま", ["/a", "/slow"]],
    ["選んだ", "裏に回った", ["/a"]],
    ["区画に落とした", "閉じた", ["/a"]],
  ])("状態を取っている間に%sタブは、消えた worktree で開かない（その後: %s）", async (how, after, expected) => {
    let release: () => void = () => {};
    const slow = new Promise<void>((resolve) => (release = resolve));
    backend.repoStatus = vi.fn(async (_d, path): Promise<RepoStatus> => {
      if (path !== "/slow") return { kind: "not_git" };
      await slow;
      return repoAt("/slow");
    });
    const saved = {
      root: { pane: { repo: 1, path: "/a", terms: 1, docs: [] } },
      focused: 0,
    } as unknown as Parameters<ReposT["restore"]>[2];
    await repos.restore(
      [
        { distro: "Ubuntu", path: "/slow", selected: "/slow-gone" },
        { distro: "Ubuntu", path: "/a", selected: null },
      ],
      1,
      saved,
    );
    const { id } = repos.list[0];
    if (how === "選んだ") repos.select(id);
    else repos.drop(repos.panes[0].id, "right", { kind: "worktree", repoId: id, path: "/slow-gone", tab: true });
    expect(repos.panes.map((p) => p.path)).toEqual(["/a"]);
    if (after === "裏に回った") repos.hidden = true;
    if (after === "閉じた") repos.closeRepo(id);
    release();
    await repos.restoredStatus;
    await Promise.resolve();
    expect(repos.panes.map((p) => p.path)).toEqual(expected);
    expect(repos.focusedPane?.path).toBe(expected.at(-1));
    expectConsistent(repos);
  });

  it("開き直している間にタブを並べ替えても、区画は保存したときのリポジトリで開く", async () => {
    let release: () => void = () => {};
    const waiting = new Promise<void>((resolve) => (release = resolve));
    backend.repoStatus = vi.fn(async (): Promise<RepoStatus> => {
      await waiting;
      return { kind: "not_git" };
    });
    const saved = {
      root: { pane: { repo: 0, path: "/a", terms: 1, docs: [] } },
      focused: 0,
    } as unknown as Parameters<ReposT["restore"]>[2];
    const restoring = repos.restore(
      [
        { distro: "Ubuntu", path: "/a", selected: null },
        { distro: "Debian", path: "/b", selected: null },
      ],
      0,
      saved,
    );
    const [a, b] = repos.list;
    repos.moveRepo(b.id, 0);
    release();
    await restoring;
    expect(repos.list.map((r) => r.id)).toEqual([b.id, a.id]);
    expect(repos.panes.map((p) => [repos.find(p.repoId)?.distro, p.path])).toEqual([["Ubuntu", "/a"]]);
    expectConsistent(repos);
  });

  it("開き直している間にタブを押して開いた区画とターミナルは、開き直した並びの右に残す", async () => {
    let release: () => void = () => {};
    const waiting = new Promise<void>((resolve) => (release = resolve));
    backend.repoStatus = vi.fn(async (): Promise<RepoStatus> => {
      await waiting;
      return { kind: "not_git" };
    });
    const saved = {
      root: { pane: { repo: 0, path: "/a", terms: 1, docs: [] } },
      focused: 0,
    } as unknown as Parameters<ReposT["restore"]>[2];
    const restoring = repos.restore(
      [
        { distro: null, path: "/a", selected: null },
        { distro: null, path: "/b", selected: null },
      ],
      0,
      saved,
    );
    const b = repos.list[1];
    repos.select(b.id);
    const clicked = repos.focusedPaneId!;
    const term = repos.termsIn(repos.focusedPane!)[0];
    // 待っている間に上下に分けた形も、向きと比率を保って残す
    repos.splitPane(clicked, "bottom");
    const split = repos.focusedPaneId!;
    const during = repos.layout;
    release();
    await restoring;
    expect(repos.panes.map((p) => p.path)).toEqual(["/b", "/b", "/a"]);
    const restoredPane = repos.panes[2].id;
    expect(repos.layout).toEqual({
      kind: "split",
      dir: "row",
      children: [{ kind: "pane", id: restoredPane }, during],
      sizes: [0.5, 0.5],
    });
    expect(during).toMatchObject({ kind: "split", dir: "column", children: [{ id: clicked }, { id: split }] });
    expect(repos.focusedPaneId).toBe(split);
    expect(repos.visible(term)).toBe(true);
    expectConsistent(repos);
  });

  it("開き直す前に同じリポジトリのタブを開いていたら、タブを足さずにそれを使い、ターミナルも残す", async () => {
    repos.defaultDistro = "Ubuntu";
    await repos.open({ distro: null, path: "/a" });
    const known = repos.list[0];
    const term = repos.termsIn(repos.focusedPane!)[0];
    const saved = {
      root: { pane: { repo: 0, path: "/a", terms: 1, docs: [] } },
      focused: 0,
    } as unknown as Parameters<ReposT["restore"]>[2];
    await repos.restore(
      [
        // 既定のディストリビューションを名前で書いても同じタブ
        { distro: "Ubuntu", path: "/a", selected: null },
        { distro: null, path: "/b", selected: null },
      ],
      0,
      saved,
    );
    expect(repos.list.map((r) => r.path)).toEqual(["/a", "/b"]);
    expect(repos.list[0].id).toBe(known.id);
    expect(repos.panes.every((p) => p.repoId === known.id)).toBe(true);
    expect(repos.panes.flatMap((p) => repos.termsIn(p)).map((t) => t.id)).toContain(term.id);
    expect(term.exited).toBe(false);
    expectConsistent(repos);
  });

  it("フォルダの状態を問い合わせている間に同じフォルダが開き直されたら、タブを足さない", async () => {
    let release: () => void = () => {};
    const waiting = new Promise<void>((resolve) => (release = resolve));
    backend.repoStatus = vi
      .fn(async (): Promise<RepoStatus> => ({ kind: "not_git" }))
      .mockImplementationOnce(async () => {
        await waiting;
        return { kind: "not_git" };
      });
    const opening = repos.open({ distro: null, path: "/a" });
    await repos.restore([{ distro: null, path: "/a", selected: null }], 0, null);
    expect(repos.list).toHaveLength(1);
    release();
    await opening;
    expect(repos.list.map((r) => r.path)).toEqual(["/a"]);
    expectConsistent(repos);
  });

  /** /r と /r-x の worktree を持つ状態。gone が null なら /r-x は一覧から消え、true ならフォルダだけ消えて prunable */
  const withWorktree = (gone: boolean | null): RepoStatus => {
    const status = repoAt("/r");
    if (status.kind !== "repo") throw new Error("repo");
    const extra = { ...status.worktrees[0], path: "/r-x", is_main: false, branch: "x", prunable: !!gone };
    return { ...status, worktrees: gone === null ? status.worktrees : [...status.worktrees, extra] };
  };

  it("最後の区画で、一覧から消えた worktree のタブを閉じきったら、メインの worktree に出し直す", async () => {
    for (const gone of [null, true]) {
      backend = fakeBackend();
      repos = new Repos(backend);
      vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
      await repos.open({ distro: null, path: "/r" });
      const repo = repos.list[0];
      const main = repos.termsIn(repos.focusedPane!)[0];
      repos.selectWorktree(repo.id, "/r-x");
      const pane = repos.focusedPane!;
      const term = repos.termsIn(pane)[0];

      // 消えていなければ、空の区画のまま残す
      repos.closeTerminal(term.id);
      expect(pane.path).toBe("/r-x");
      repos.addTerminal(pane.id);

      // エージェントが worktree を消した（gone が null なら一覧から消え、true ならフォルダだけ消えて prunable）
      vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(gone));
      await repos.refresh(repo.id);
      repos.closeTerminal(repos.termsIn(pane)[0].id);
      expect(repos.panes).toEqual([pane]);
      expect(pane.path).toBe("/r");
      expect(repos.termsIn(pane)).toEqual([main]);
      expect(repo.selected).toBe("/r");
      expectConsistent(repos);
    }
  });

  it("空の最後の区画が出している worktree が消えたと分かったら、メインの worktree に出し直す", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    repos.selectWorktree(repo.id, "/r-x");
    const pane = repos.focusedPane!;
    repos.closeTerminal(repos.termsIn(pane)[0].id);
    expect(pane.path).toBe("/r-x");

    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(null));
    await repos.refresh(repo.id);
    expect(pane.path).toBe("/r");
    expect(repos.termsIn(pane)).toHaveLength(1);
    expectConsistent(repos);
  });

  it("消えた worktree の空の区画を残してほかの区画を閉じたら、残った区画をメインの worktree に出し直す", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    repos.selectWorktree(repo.id, "/r-x");
    const pane = repos.focusedPane!;
    repos.closeTerminal(repos.termsIn(pane)[0].id);
    repos.splitPane(pane.id, "right");
    const other = repos.focusedPaneId!;
    expect(repos.panes).toHaveLength(2);

    // 区画が 2 つある間に消えたと分かっても、空の区画はそのまま（閉じるのは利用者に任せる）
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(null));
    await repos.refresh(repo.id);
    expect(pane.path).toBe("/r-x");

    repos.closePane(other);
    expect(repos.panes).toEqual([pane]);
    expect(pane.path).toBe("/r");
    expectConsistent(repos);
  });

  it("消えた worktree のタブを閉じきってほかのリポジトリに移った後、タブを選び直すと、メインの worktree を出す", async () => {
    vi.mocked(backend.repoStatus).mockImplementation(async (_distro, path) =>
      path === "/other" ? repoAt("/other") : withWorktree(false),
    );
    await repos.open({ distro: null, path: "/r" });
    await repos.open({ distro: null, path: "/other" });
    const [repo] = repos.list;
    repos.select(repo.id);
    repos.selectWorktree(repo.id, "/r-x");
    const pane = repos.focusedPane!;
    expect(repos.panes).toHaveLength(2);

    vi.mocked(backend.repoStatus).mockImplementation(async (_distro, path) =>
      path === "/other" ? repoAt("/other") : withWorktree(null),
    );
    await repos.refresh(repo.id);
    // 区画が 2 つあるので、タブを閉じきると区画も閉じ、ほかのリポジトリの区画に移る
    repos.closeTerminal(repos.termsIn(pane)[0].id);
    expect(repos.panes).toHaveLength(1);
    expect(repos.focusedPane?.repoId).not.toBe(repo.id);

    // 消えた場所に新しいターミナルを開き直さず、メインの worktree を出す
    repos.select(repo.id);
    expect(repos.focusedPane?.path).toBe("/r");
    expect(repo.groups.find((g) => g.path === "/r-x")?.terms ?? []).toHaveLength(0);
    expect(worktreeItems(repo).map((i) => i.path)).toEqual(["/r"]);
    expectConsistent(repos);
  });

  it("消えた worktree の空の区画が残っていても、タブを押したり落としたりするとメインの worktree を出す", async () => {
    vi.mocked(backend.repoStatus).mockImplementation(async (_distro, path) =>
      path === "/other" ? repoAt("/other") : withWorktree(false),
    );
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    repos.selectWorktree(repo.id, "/r-x");
    const stale = repos.focusedPane!;
    repos.closeTerminal(repos.termsIn(stale)[0].id);
    await repos.open({ distro: null, path: "/other" });
    expect(repos.panes).toHaveLength(2);
    vi.mocked(backend.repoStatus).mockImplementation(async (_distro, path) =>
      path === "/other" ? repoAt("/other") : withWorktree(null),
    );
    await repos.refresh(repo.id);
    expect(stale.path).toBe("/r-x");
    expect(repo.selected).toBe("/r-x");
    // 左のファイル・変更の欄は、消えたことを見て案内を出す
    expect(repos.vanished(repo, "/r-x")).toBe(true);
    expect(repos.vanished(repo, "/r")).toBe(false);
    expect(repos.mainPath(repo)).toBe("/r");

    // タブを区画の端に落としても、消えた場所にターミナルを開かない
    const otherPane = repos.panes.find((p) => p !== stale)!;
    repos.drop(otherPane.id, "right", { kind: "worktree", repoId: repo.id, path: repo.selected, tab: true });
    expect(repos.focusedPane?.path).toBe("/r");
    expect(repos.group(repo, "/r-x")?.terms ?? []).toHaveLength(0);
    repos.closePane(repos.focusedPaneId!);

    // タブを押すと、空の区画にメインの worktree を出す（区画は足さない）
    repos.select(repo.id);
    expect(repos.panes).toHaveLength(2);
    expect(repos.focusedPaneId).toBe(stale.id);
    expect(stale.path).toBe("/r");
    expect(repos.group(repo, "/r-x")?.terms ?? []).toHaveLength(0);
    expectConsistent(repos);
  });

  it("消えた worktree の区画にファイルのタブだけが残っていても、タブを押すとファイルのタブを残してメインの worktree を出す", async () => {
    for (const keepMain of [true, false]) {
      backend = fakeBackend();
      repos = new Repos(backend);
      vi.mocked(backend.repoStatus).mockImplementation(async (_distro, path) =>
        path === "/other" ? repoAt("/other") : withWorktree(false),
      );
      await repos.open({ distro: null, path: "/r" });
      const repo = repos.list[0];
      const main = repos.termsIn(repos.focusedPane!)[0];
      if (!keepMain) repos.closeTerminal(main.id);
      repos.selectWorktree(repo.id, "/r-x");
      const stale = repos.focusedPane!;
      repos.closeTerminal(repos.termsIn(stale)[0].id);
      repos.openFile("/r-x/a.txt", null, false, repo.id);
      const doc = stale.docs[0];
      doc.dirty = true;
      await repos.open({ distro: null, path: "/other" });
      vi.mocked(backend.repoStatus).mockImplementation(async (_distro, path) =>
        path === "/other" ? repoAt("/other") : withWorktree(null),
      );
      await repos.refresh(repo.id);

      repos.select(repo.id);
      expect(repos.panes).toHaveLength(2);
      expect(repos.focusedPaneId).toBe(stale.id);
      expect(stale.path).toBe("/r");
      // ファイルのタブと編集中の内容は残す
      expect(stale.docs).toEqual([doc]);
      expect(stale.docs[0].dirty).toBe(true);
      if (keepMain) {
        // メインの worktree の裏にあったターミナルを引き取る
        expect(repos.termsIn(stale)).toEqual([main]);
      } else {
        // ターミナルがなければ、見ていたファイルを出し続け、ターミナルは開かない
        expect(repos.termsIn(stale)).toHaveLength(0);
        expect(stale.activeDocId).toBe(doc.id);
      }
      expect(repos.group(repo, "/r-x")?.terms ?? []).toHaveLength(0);
      expectConsistent(repos);
    }
  });

  it("動いているターミナルのある区画で別の worktree を選ぶと、下に区画を足して開く", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    const top = repos.focusedPane!;
    const main = repos.termsIn(top)[0];

    repos.selectWorktree(repo.id, "/r-x", true);
    const below = repos.focusedPane!;
    expect(below).not.toBe(top);
    expect(repos.layout).toEqual({
      kind: "split",
      dir: "column",
      children: [
        { kind: "pane", id: top.id },
        { kind: "pane", id: below.id },
      ],
      sizes: [0.5, 0.5],
    });
    // 元の区画のターミナルは見えたまま動かす
    expect(top.path).toBe("/r");
    expect(repos.termsIn(top)).toEqual([main]);
    expect(below.path).toBe("/r-x");
    expect(repos.termsIn(below)).toHaveLength(1);
    expect(repo.selected).toBe("/r-x");

    // ほかの区画に出している worktree を選び直したら、区画を足さずにそこへ移る
    repos.selectWorktree(repo.id, "/r", true);
    expect(repos.panes).toHaveLength(2);
    expect(repos.focusedPaneId).toBe(top.id);
    expectConsistent(repos);
  });

  it("別の worktree のものを、動いているターミナルのある区画の真ん中に落とすと、入れ替えずに下に区画を足す", async () => {
    vi.mocked(backend.repoStatus).mockImplementation(async (_distro, path) =>
      path === "/other" ? repoAt("/other") : withWorktree(false),
    );
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    const top = repos.focusedPane!;
    const main = repos.termsIn(top)[0];
    const column = (...ids: number[]) => ({
      kind: "split",
      dir: "column",
      children: ids.map((id) => ({ kind: "pane", id })),
      sizes: ids.map(() => 1 / ids.length),
    });

    // 左の一覧の項目
    const item = { kind: "worktree", repoId: repo.id, path: "/r-x" } as const;
    expect(repos.dropZone(top.id, "center", item)?.zone).toBe("bottom");
    repos.drop(top.id, "center", item);
    const below = repos.focusedPane!;
    expect(repos.layout).toEqual(column(top.id, below.id));
    expect(repos.termsIn(top)).toEqual([main]);
    expect(below.path).toBe("/r-x");
    const worktreeTerm = repos.termsIn(below)[0];

    // 別の worktree のターミナルのタブ。元の区画は空になったので閉じる
    const term = { kind: "term", termId: worktreeTerm.id } as const;
    expect(repos.dropZone(top.id, "center", term)?.zone).toBe("bottom");
    repos.drop(top.id, "center", term);
    expect(repos.pane(below.id)).toBeUndefined();
    const moved = repos.focusedPane!;
    expect(repos.layout).toEqual(column(top.id, moved.id));
    expect(repos.termsIn(top)).toEqual([main]);
    expect(repos.termsIn(moved)).toEqual([worktreeTerm]);

    // ほかのリポジトリのタブ
    await repos.open({ distro: null, path: "/other" });
    const other = repos.list[1];
    const tab = { kind: "worktree", repoId: other.id, path: other.selected, tab: true } as const;
    expect(repos.dropZone(top.id, "center", tab)?.zone).toBe("bottom");

    // 同じ worktree のものは、その区画に出す
    expect(repos.dropZone(top.id, "center", { kind: "worktree", repoId: repo.id, path: "/r" })?.zone).toBe("center");
    expect(repos.dropZone(top.id, "center", { kind: "term", termId: main.id })?.zone).toBe("center");
    // 端に落としたときは、落とした向きのまま
    expect(repos.dropZone(top.id, "left", item)?.zone).toBe("left");
    expectConsistent(repos);
  });

  it("ドラッグ中にポインターを止めていても、区画のターミナルが終了したら枠を出し直す", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    const pane = repos.focusedPane!;
    const main = repos.termsIn(pane)[0];
    const rect = { x: 0, y: 0, w: 400, h: 200 };
    const { paneAt, zoneFor } = drag;
    try {
      drag.paneAt = () => ({ paneId: pane.id, rect });
      drag.zoneFor = (paneId, zone, source) => repos.dropZone(paneId, zone, source);
      // 区画の真ん中で止めている
      drag.x = 200;
      drag.y = 100;
      drag.source = { kind: "worktree", repoId: repo.id, path: "/r-x" };
      expect(drag.target).toMatchObject({ paneId: pane.id, zone: "bottom", rect: { ...rect, y: 100, h: 100 } });

      repos.markExited(repo.id, "/r", main.id);
      expect(drag.target).toMatchObject({ paneId: pane.id, zone: "center", rect });
    } finally {
      drag.source = null;
      drag.paneAt = paneAt;
      drag.zoneFor = zoneFor;
    }
  });

  it("動いているターミナルのない区画の真ん中に落としたときは、その区画で入れ替える", async () => {
    for (const how of ["closed", "exited"] as const) {
      backend = fakeBackend();
      repos = new Repos(backend);
      vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
      await repos.open({ distro: null, path: "/r" });
      const repo = repos.list[0];
      const pane = repos.focusedPane!;
      const main = repos.termsIn(pane)[0];
      if (how === "closed") repos.closeTerminal(main.id);
      else repos.markExited(repo.id, "/r", main.id);
      const item = { kind: "worktree", repoId: repo.id, path: "/r-x" } as const;
      expect(repos.dropZone(pane.id, "center", item)?.zone, how).toBe("center");
      repos.drop(pane.id, "center", item);
      expect(repos.panes, how).toEqual([pane]);
      expect(pane.path, how).toBe("/r-x");
      expectConsistent(repos);
    }
  });

  it("区画に動いているターミナルがないとき・キーで worktree を移るときは、その区画で入れ替える", async () => {
    for (const how of ["closed", "exited", "cycle"] as const) {
      backend = fakeBackend();
      repos = new Repos(backend);
      vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
      await repos.open({ distro: null, path: "/r" });
      const repo = repos.list[0];
      const pane = repos.focusedPane!;
      const main = repos.termsIn(pane)[0];
      if (how === "closed") repos.closeTerminal(main.id);
      if (how === "exited") repos.markExited(repo.id, "/r", main.id);
      if (how === "cycle") repos.cycleWorktree(1);
      else repos.selectWorktree(repo.id, "/r-x", true);
      expect(repos.panes, how).toEqual([pane]);
      expect(pane.path, how).toBe("/r-x");
      expect(repos.termsIn(pane), how).toHaveLength(1);
      expectConsistent(repos);
    }
  });

  it("prunable の worktree を選んでも、消えたフォルダでシェルを開かず、空の区画も足さない", async () => {
    for (const opened of [true, false]) {
      backend = fakeBackend();
      repos = new Repos(backend);
      vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
      await repos.open({ distro: null, path: "/r" });
      const repo = repos.list[0];
      const top = repos.focusedPane!;
      const main = repos.termsIn(top)[0];
      if (opened) {
        // 一度開いてターミナルをすべて閉じる（足した区画は空になって閉じる）
        repos.selectWorktree(repo.id, "/r-x", true);
        repos.closeTerminal(repos.termsIn(repos.focusedPane!)[0].id);
        expect(repos.panes).toEqual([top]);
      }
      // フォルダだけ消えて prunable になる
      vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(true));
      await repos.refresh(repo.id);

      repos.selectWorktree(repo.id, "/r-x", true);
      expect(repos.panes, `${opened}`).toEqual([top]);
      expect(top.path).toBe("/r-x");
      expect(repos.group(repo, "/r-x")?.terms ?? []).toHaveLength(0);
      // 左の欄の「メインの worktree に移る」で、裏に回ったターミナルに戻る
      repos.selectWorktree(repo.id, repos.mainPath(repo));
      expect(top.path).toBe("/r");
      expect(repos.termsIn(top)).toEqual([main]);
      expectConsistent(repos);
    }
  });

  it("消えた worktree では、手で開くターミナル・区画の分割・指示の依頼でもシェルを開かない", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    const top = repos.focusedPane!;
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(true));
    await repos.refresh(repo.id);
    repos.selectWorktree(repo.id, "/r-x", true);
    expect(top.path).toBe("/r-x");
    const layout = repos.layout;

    // 空の区画の「ターミナルを開く」・新しいターミナルのキー・起動プリセット
    expect(repos.addTerminal(top.id)).toBe(false);
    expect(repos.addTerminal(top.id, "claude", "Claude Code")).toBe(false);
    expect(repos.notice).toMatchObject({ error: true });
    // 区画の分割は、区画を足す前に止める
    repos.splitPane(top.id, "right");
    // エージェントへの依頼も、区画を足す前に止める
    repos.startAgent(repo.id, "/r-x", "claude", "claude '直して'");
    expect(repos.panes).toEqual([top]);
    expect(repos.layout).toBe(layout);
    expect(repos.group(repo, "/r-x")?.terms ?? []).toHaveLength(0);

    // 消えていない worktree では開ける
    repos.selectWorktree(repo.id, "/r");
    expect(repos.addTerminal(top.id)).toBe(true);
    expectConsistent(repos);
  });

  it("タブのフォルダがないと分かったら（no_dir）、そのフォルダとその下ではシェルを開かない", async () => {
    for (const git of [true, false]) {
      backend = fakeBackend();
      repos = new Repos(backend);
      if (git) vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
      await repos.open({ distro: null, path: "/r" });
      const repo = repos.list[0];
      const top = repos.focusedPane!;
      const main = repos.termsIn(top)[0];
      vi.mocked(backend.repoStatus).mockResolvedValue({ kind: "no_dir" });
      await repos.refresh(repo.id);
      const layout = repos.layout;

      expect(repos.addTerminal(top.id), `${git}`).toBe(false);
      expect(repos.notice).toMatchObject({ error: true });
      repos.splitPane(top.id, "bottom");
      repos.startAgent(repo.id, "/r", "claude", "claude '直して'");
      expect(repos.panes).toEqual([top]);
      expect(repos.layout).toBe(layout);
      expect(repos.termsIn(top)).toEqual([main]);
      expect(repos.missingFolder(repo, "/r/sub")).toBe(true);
      // タブのフォルダの外にある worktree は、あるかどうか分からないので止めない
      expect(repos.missingFolder(repo, "/r-x")).toBe(false);
      expectConsistent(repos);
    }
  });

  it("エージェントの起動を止めたときは、頼んだという知らせで上書きしない", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    const request = {
      repoPath: "/r",
      path: "/r-new",
      branch: "feat",
      source: { kind: "new", base: "main" },
      note: "",
    } as const;

    // フォルダがあれば起動して、頼んだことを知らせる
    repos.askToCreateWorktree(repo.id, request, "claude");
    expect(repos.notice).toMatchObject({ error: false });
    expect(repos.group(repo, "/r")?.terms.at(-1)?.presetName).toBe("Claude Code");

    // 変更のレビューも同じく、その worktree の新しいターミナルで CLI を起動する
    // シェルが開いてしばらく終わらなければ知らせる（開けずに終わったら知らせない）
    vi.useFakeTimers();
    const opened = vi.fn();
    expect(repos.askToReview(repo.id, "/r", null, "docs/a.md", "opencode", opened)).toBe(true);
    expect(repos.notice).toMatchObject({ error: false });
    const review = repos.group(repo, "/r")!.terms.at(-1)!;
    expect(review.presetName).toBe("OpenCode");
    expect(review.command).toMatch(/; opencode --prompt "\$MEGURI_PROMPT"/);
    expect(opened).not.toHaveBeenCalled();
    repos.setTermDistro(repo.id, "/r", review.id, null);
    expect(opened).not.toHaveBeenCalled();
    vi.advanceTimersByTime(15_000);
    expect(opened).toHaveBeenCalledTimes(1);
    // 開いた後で作業場所を開けずに終わった
    const failed = vi.fn();
    repos.askToReview(repo.id, "/r", null, "", "opencode", failed);
    const failedTerm = repos.group(repo, "/r")!.terms.at(-1)!;
    repos.setTermDistro(repo.id, "/r", failedTerm.id, null);
    repos.markExited(repo.id, "/r", failedTerm.id);
    vi.advanceTimersByTime(15_000);
    expect(failed).not.toHaveBeenCalled();
    vi.useRealTimers();

    // 作成ダイアログを開いている間にメインのフォルダが消えた
    vi.mocked(backend.repoStatus).mockResolvedValue({ kind: "no_dir" });
    await repos.refresh(repo.id);
    const before = repos.group(repo, "/r")?.terms.length;
    repos.askToCreateWorktree(repo.id, request, "claude");
    expect(repos.notice).toMatchObject({ error: true });
    repos.askToResolve(repo.id, "/r", ["a.txt"], "codex");
    expect(repos.notice).toMatchObject({ error: true });
    expect(repos.group(repo, "/r")?.terms.length).toBe(before);
    expectConsistent(repos);
  });

  it("ターミナルの一覧から、裏に回った worktree のターミナルに移ると、その worktree を出してタブを選ぶ", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    repos.selectWorktree(repo.id, "/r-x", true);
    const target = repos.group(repo, "/r-x")!.terms[0];
    repos.closePane(target.pane!);
    expect(target.pane).toBeNull();
    expect(repos.focusedPane?.path).toBe("/r");

    repos.jumpToTerminal(target.id);
    expect(repos.focusedPane?.path).toBe("/r-x");
    expect(repos.focusedPane?.activeTermId).toBe(target.id);
    expect(target.focusRequest).toBe(1);
    expectConsistent(repos);
  });

  it("エクスプローラーから落としたファイルは、区画のターミナルの入力欄に WSL のパスを貼り、読めないものは知らせる", async () => {
    // 途中で null を入れるので、型の絞り込みを受けずに今の知らせを読む
    const noticeNow = () => repos.notice;
    repos.defaultDistro = "Ubuntu";
    await repos.open({ distro: null, path: "/r" });
    const pane = repos.focusedPane!;
    const term = repos.termsIn(pane)[0];
    // シェルがまだ開いていなければ、ディストリビューションは分からないものとして直す（何も貼らずに知らせる）
    const dropped = ["C:\\a.png", "\\\\wsl.localhost\\Ubuntu\\home\\me\\b c"];
    vi.mocked(backend.droppedPaths).mockResolvedValue({ text: "", skipped: dropped, unmounted: [] });
    await repos.dropFiles(pane.id, dropped);
    expect(backend.droppedPaths).toHaveBeenCalledWith(dropped, null);
    expect(term.paste).toBeNull();
    expect(repos.notice).toMatchObject({ error: true });

    // シェルが開いたら、そのディストリビューションで直して貼る
    repos.setTermDistro(repos.list[0].id, "/r", term.id, "Ubuntu");
    repos.notice = null;
    vi.mocked(backend.droppedPaths).mockResolvedValue({
      text: "/mnt/c/a.png '/home/me/b c'",
      skipped: [],
      unmounted: [],
    });
    await repos.dropFiles(pane.id, dropped);
    expect(vi.mocked(backend.droppedPaths).mock.lastCall?.[1]).toBe("Ubuntu");
    expect(term.paste?.text).toBe("/mnt/c/a.png '/home/me/b c' ");
    expect(repos.notice).toBeNull();

    term.paste = null;
    vi.mocked(backend.droppedPaths).mockResolvedValue({ text: "", skipped: ["\\\\server\\share\\x"], unmounted: [] });
    await repos.dropFiles(pane.id, ["\\\\server\\share\\x"]);
    expect(term.paste).toBeNull();
    expect(repos.notice).toMatchObject({ error: true });
    expect(noticeNow()?.text).not.toContain("mount");

    // マウントしていないと分かったドライブだけ、どのドライブかとマウントの仕方を知らせる（詳細にも入れる）
    vi.mocked(backend.droppedPaths).mockResolvedValue({
      text: "",
      skipped: ["G:\\a.xlsx", "C:\\b.txt"],
      unmounted: ["G:\\a.xlsx"],
    });
    await repos.dropFiles(pane.id, ["G:\\a.xlsx", "C:\\b.txt"]);
    expect(noticeNow()?.text).toContain("G:");
    expect(noticeNow()?.text).not.toContain("C:");
    expect(noticeNow()?.text).toContain("sudo mount -t drvfs G: /mnt/g");
    expect(noticeNow()?.detail).toContain("sudo mount -t drvfs G: /mnt/g");

    // ターミナルを開いたときのディストリビューションで直す（後で WSL の既定が変わっても取り違えない）
    repos.setTermDistro(repos.list[0].id, "/r", term.id, "Debian");
    await repos.dropFiles(pane.id, ["C:\\a.png"]);
    expect(vi.mocked(backend.droppedPaths).mock.lastCall?.[1]).toBe("Debian");

    // パスを直している間にワークスペースを切り替えて裏に回ったら、貼らない（見えていないターミナルに入力しない）
    term.paste = null;
    let answer: (dropped: { text: string; skipped: string[]; unmounted: string[] }) => void = () => {};
    /** 変換を頼んだ回数（変換が始まってから表示を変えるため） */
    const asked = () => vi.mocked(backend.droppedPaths).mock.calls.length;
    vi.mocked(backend.droppedPaths).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    let before = asked();
    const dropping = repos.dropFiles(pane.id, ["C:\\a.png"]);
    await vi.waitFor(() => expect(asked()).toBe(before + 1));
    repos.hidden = true;
    answer({ text: "/mnt/c/a.png", skipped: [], unmounted: [] });
    await dropping;
    expect(term.paste).toBeNull();
    expect(repos.notice).toMatchObject({ error: true });
    repos.hidden = false;

    // パスを直している間に一度表から外れたら、戻っていても貼らない
    vi.mocked(backend.droppedPaths).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    before = asked();
    const away = repos.dropFiles(pane.id, ["C:\\a.png"]);
    await vi.waitFor(() => expect(asked()).toBe(before + 1));
    repos.markHidden(repos.list[0].id, "/r", term.id);
    answer({ text: "/mnt/c/a.png", skipped: [], unmounted: [] });
    await away;
    expect(term.paste).toBeNull();

    // 続けて落としたものは、答えが逆の順に届いても落とした順に貼る
    const answers: ((d: { text: string; skipped: string[]; unmounted: string[] }) => void)[] = [];
    vi.mocked(backend.droppedPaths).mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    const pasted: string[] = [];
    // 代入で null に絞り込まれないよう、ターミナルから読み直す
    const pastedText = () => repos.termsIn(pane)[0].paste?.text ?? "";
    const first = repos.dropFiles(pane.id, ["C:\\1.png"]);
    const second = repos.dropFiles(pane.id, ["C:\\2.png"]);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers[0]({ text: "/mnt/c/1.png", skipped: [], unmounted: [] });
    await first;
    pasted.push(pastedText());
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]({ text: "/mnt/c/2.png", skipped: [], unmounted: [] });
    await second;
    pasted.push(pastedText());
    expect(pasted).toEqual(["/mnt/c/1.png ", "/mnt/c/2.png "]);
    term.paste = null;

    // パスを直している間にダイアログを開いたら、貼らない
    let dialog = false;
    vi.mocked(backend.droppedPaths).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    before = asked();
    const behindDialog = repos.dropFiles(pane.id, ["C:\\a.png"], () => !dialog);
    await vi.waitFor(() => expect(asked()).toBe(before + 1));
    dialog = true;
    answer({ text: "/mnt/c/a.png", skipped: [], unmounted: [] });
    await behindDialog;
    expect(term.paste).toBeNull();

    // 終わったターミナルには貼らない
    repos.markExited(repos.list[0].id, "/r", term.id);
    expect(repos.shownTerminal(pane.id)).toBeNull();
  });

  it("差分・ファイルで選んだ行への指示をためると、その worktree の一覧に入り、件数を知らせる", async () => {
    await repos.open({ distro: null, path: "/r" });
    const ref = { path: "a.ts", side: "work", from: 1, to: 1, text: "" } as const;
    repos.queueReview(repos.list[0].id, "/r", ref, "直す");
    repos.queueReview(repos.list[0].id, "/r", ref, "もう一つ");
    expect(repos.reviews.list(repos.list[0].id, "/r")).toHaveLength(2);
    expect(repos.notice?.text).toContain("2");
  });

  it("区画を足す場所は区画の形で決め、最大化は足す・閉じる・ほかの区画に移ると戻す", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    const first = repos.focusedPane!;
    // 横長の区画なら右に足す
    repos.areaSize = () => ({ w: 1200, h: 500 });
    repos.selectWorktree(repo.id, "/r-x", true);
    expect(repos.layout).toMatchObject({ kind: "split", dir: "row" });
    const second = repos.focusedPane!;

    repos.toggleMaximize();
    expect(repos.maximized).toBe(second.id);
    repos.toggleMaximize();
    expect(repos.maximized).toBeNull();
    repos.toggleMaximize(second.id);
    repos.focusPane(first.id);
    expect(repos.maximized).toBeNull();
    repos.toggleMaximize(first.id);
    repos.splitPane(first.id, "right");
    expect(repos.maximized).toBeNull();
    expectConsistent(repos);
  });

  it("区画ごと動かす: 真ん中なら入れ替え、端なら隣に移す。大きさはそろえられる", async () => {
    await repos.open({ distro: null, path: "/r" });
    const a = repos.focusedPane!;
    repos.splitPane(a.id, "right");
    const b = repos.focusedPane!;
    repos.splitPane(b.id, "right");
    const c = repos.focusedPane!;
    const order = () => paneIds(repos.layout);
    expect(order()).toEqual([a.id, b.id, c.id]);

    expect(repos.dropZone(c.id, "center", { kind: "pane", paneId: a.id })).toEqual({ paneId: c.id, zone: "center" });
    repos.drop(c.id, "center", { kind: "pane", paneId: a.id });
    expect(order()).toEqual([c.id, b.id, a.id]);
    expect(repos.focusedPaneId).toBe(a.id);
    repos.drop(c.id, "left", { kind: "pane", paneId: a.id });
    expect(order()).toEqual([a.id, c.id, b.id]);
    repos.drop(a.id, "center", { kind: "pane", paneId: a.id });
    expect(order()).toEqual([a.id, c.id, b.id]);

    repos.equalizePanes();
    expect(repos.layout?.kind === "split" && repos.layout.sizes.every((s) => Math.abs(s - 1 / 3) < 1e-9)).toBe(true);
    expectConsistent(repos);
  });

  it("終了したターミナルだけの区画と、ほかの区画をまとめて閉じる（中のターミナルは裏で動き続ける）", async () => {
    await repos.open({ distro: null, path: "/r" });
    const a = repos.focusedPane!;
    repos.splitPane(a.id, "right");
    const b = repos.focusedPane!;
    repos.splitPane(b.id, "right");
    const c = repos.focusedPane!;
    const repo = repos.list[0];
    for (const t of repos.termsIn(b)) repos.markExited(repo.id, "/r", t.id);
    expect(exitedOnlyPanes(repos).map((p) => p.id)).toEqual([b.id]);
    await closePanes(repos, exitedOnlyPanes(repos));
    expect(paneIds(repos.layout)).toEqual([a.id, c.id]);

    const running = repos.termsIn(c)[0];
    await closePanes(
      repos,
      repos.panes.filter((p) => p.id !== a.id),
    );
    expect(paneIds(repos.layout)).toEqual([a.id]);
    expect(running.pane).toBeNull();
    expect(running.exited).toBe(false);
    expectConsistent(repos);
  });

  it("最大化で隠した区画のターミナルの出力には新しい出力の印を付け、戻したら見たものとする", async () => {
    await repos.open({ distro: null, path: "/r" });
    const a = repos.focusedPane!;
    const hiddenTerm = repos.termsIn(a)[0];
    repos.splitPane(a.id, "right");
    repos.toggleMaximize();
    expect(repos.visible(hiddenTerm)).toBe(false);
    repos.markOutput(repos.list[0].id, "/r", hiddenTerm.id);
    expect(hiddenTerm.unread).toBe(true);
    repos.toggleMaximize();
    expect(hiddenTerm.unread).toBe(false);
  });

  it("区画ごと端に動かすときの枠は、元の場所から外して入れた後の場所に出す", async () => {
    await repos.open({ distro: null, path: "/r" });
    const a = repos.focusedPane!;
    repos.splitPane(a.id, "right");
    const b = repos.focusedPane!;
    // 画面の座標（左上）を返しても、区画の場所は区画を並べる場所の左上から数える
    repos.areaSize = () => ({ x: 300, y: 40, w: 1006, h: 400 }) as { w: number; h: number };
    // 右の区画を左の区画の左端に落とすと、左半分に入る（今の左の区画の半分ではない）
    expect(repos.previewPaneMove(b.id, a.id, "left")).toEqual({ x: 0, y: 0, w: 500, h: 400 });
    expect(repos.previewPaneMove(a.id, a.id, "left")).toBeNull();
  });

  it("区画をまとめて閉じるとき、保存していないファイルがあれば合わせて 1 度確認し、やめたらどれも閉じない", async () => {
    await repos.open({ distro: null, path: "/r" });
    const a = repos.focusedPane!;
    // ファイルはターミナルの区画の上に足した区画に開く
    repos.openFile("/r/x.txt", null, false, repos.list[0].id);
    repos.focusPane(a.id);
    repos.openFile("/r/y.txt", null, false, repos.list[0].id);
    const editor = repos.panes.find((p) => p.docs.length > 0)!;
    for (const d of editor.docs) repos.setDocDirty(d.id, true);
    repos.splitPane(a.id, "right");
    const other = repos.focusedPane!;
    const closing = [editor, other];

    const canceled = closePanes(repos, closing);
    expect(confirmRequest()?.message).toContain("2");
    answerConfirm(false);
    await canceled;
    expect(repos.panes).toHaveLength(3);

    const done = closePanes(repos, closing);
    answerConfirm(true);
    await done;
    expect(paneIds(repos.layout)).toEqual([a.id]);
    expectConsistent(repos);
  });

  it("シェルを起動できなかった（終わったものとした）エージェントのターミナルは、指示の送り先の候補から外す", async () => {
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    repos.startAgent(repo.id, "/r", "claude", "claude 'x'");
    const agent = repos.group(repo, "/r")!.terms.at(-1)!;
    expect(repos.agentTargets(repo.id, "/r").preferred?.id).toBe(agent.id);
    repos.markExited(repo.id, "/r", agent.id);
    expect(repos.agentTargets(repo.id, "/r").terms.some((t) => t.id === agent.id)).toBe(false);
    expect(repos.agentTargets(repo.id, "/r").preferred).toBeNull();
    expect(repos.pasteToTerminal(agent.id, "x")).toBe(false);
  });

  it("手で起動した CLI が問い合わせか知らせを送ってきたら、前回の会話の案内を消し、エージェントとして扱う", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
    await repos.open({ distro: "Ubuntu", path: "/r" });
    const repo = repos.list[0];
    const term = repos.group(repo, "/r")!.terms[0];
    const offer = () => ({ cli: "claude" as const, several: false, distro: "Ubuntu" });
    term.resume = offer();
    // 分かる前でも、選んでいる worktree のものはシェルとして選べる（最初には選ばない）
    const before = repos.agentTargets(repo.id, "/r-x");
    expect(before.others.map((o) => o.term.id)).toEqual([term.id]);
    expect(before.preferred).toBeNull();

    repos.markStatusQuery(repo.id, "/r", term.id);
    expect(term).toMatchObject({ resume: null, agent: true, cli: "claude" });
    expect(repos.agentTargets(repo.id, "/r-x").preferred?.id).toBe(term.id);
    // CLI が終わってシェルのプロンプトに戻ったら、送り先として最初に選ばない
    repos.markPrompt(repo.id, "/r", term.id);
    expect(repos.agentTargets(repo.id, "/r-x").preferred).toBeNull();
    // 終わる前の知らせを後から見ても、エージェントが動いているとはみなさない
    repos.setStatus(repo.id, "/r", term.id, { state: "idle", kind: null, app: null }, true);
    expect(repos.agentTargets(repo.id, "/r-x").preferred).toBeNull();

    // 問い合わせずに知らせる CLI（codex）でも消し、名乗ったものに替える
    term.resume = offer();
    repos.setStatus(repo.id, "/r", term.id, { state: "idle", kind: null, app: "codex" });
    expect(term).toMatchObject({ resume: null, cli: "codex" });
    // 問い合わせてから名乗る CLI（agy）や知らないものを、claude のままにしない
    for (const [app, cli] of [
      ["antigravity", "agy"],
      ["other", null],
    ] as const) {
      repos.markStatusQuery(repo.id, "/r", term.id);
      repos.setStatus(repo.id, "/r", term.id, { state: "idle", kind: null, app });
      expect(term.cli).toBe(cli);
    }
    // 名乗った CLI が替わったら保存する（ほかの操作をせずに閉じても、次に案内を出せるように）
    const onchange = vi.spyOn(repos, "onchange");
    repos.setStatus(repo.id, "/r", term.id, { state: "idle", kind: null, app: "copilot" });
    expect(term.cli).toBe("copilot");
    expect(onchange).toHaveBeenCalledTimes(1);
    onchange.mockRestore();
    // 状態がなくなった知らせだけでは消さない
    term.resume = offer();
    repos.setStatus(repo.id, "/r", term.id, null);
    expect(term.resume).not.toBeNull();
    // 「続ける」を押して動き出すのを待っているものは残す
    term.resume = { ...offer(), pending: true };
    repos.markStatusQuery(repo.id, "/r", term.id);
    expect(term.resume?.pending).toBe(true);
    // 続けて開いたターミナルが問い合わせただけで終わったら、案内を戻す
    const again = term.resumeFrom;
    term.resumeFrom = term.id;
    repos.markStatusQuery(repo.id, "/r", term.id);
    expect(term.resumeFrom).toBe(term.id);
    term.resumeFrom = again;
    // シェルとして選んだ後にその worktree から離れても、候補に残る
    term.agent = false;
    repos.selectWorktree(repo.id, "/r-x");
    expect(repo.selected).toBe("/r-x");
    expect(repos.agentTargets(repo.id, "/r-x").others.map((o) => o.term.id)).toContain(term.id);
    // 終わった後に遅れて届いたものでは、戻した案内を消さない
    repos.markExited(repo.id, "/r", term.id);
    term.resume = offer();
    repos.markStatusQuery(repo.id, "/r", term.id);
    repos.setStatus(repo.id, "/r", term.id, { state: "idle", kind: null, app: "claude-code" });
    expect(term.resume).not.toBeNull();
  });

  it("別の worktree の差分への指示は、選んでいる worktree のエージェントに、対象のパスを添えて返せる", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
    await repos.open({ distro: "Ubuntu", path: "/r" });
    const repo = repos.list[0];
    const prefs = { agentCli: "claude" as const, setAgentCli: vi.fn() };
    // 選んでいる worktree にシェルしかなければ、新しく起動するものを選ぶ
    expect(agentTargets(repos, prefs, repo.id, "/r-x").initial).toBe("new:claude");
    repos.startAgent(repo.id, "/r", "claude", "claude 'x'");
    const agent = repos.group(repo, "/r")!.terms.at(-1)!;
    const dest = `term:${agent.id}`;
    const targets = agentTargets(repos, prefs, repo.id, "/r-x");
    expect(targets.initial).toBe(dest);
    const shell = repos.group(repo, "/r")!.terms[0];
    // 選んでいる worktree のシェルは、シェルと添えて出す
    expect(targets.options.filter((o) => o.elsewhere).map((o) => [o.value, /シェル|shell/.test(o.label)])).toEqual([
      [`term:${shell.id}`, true],
      [dest, false],
    ]);
    const text = { text: "a.ts の 1 行目について: 直す", summary: "" };
    expect(sendToAgent(repos, prefs, repo.id, "/r-x", text, dest)).toBe(true);
    expect(agent.paste?.text).toContain("/r-x");
    expect(agent.paste?.text).toContain(text.text);
    // 同じ worktree なら、そのまま渡す
    sendToAgent(repos, prefs, repo.id, "/r", text, dest);
    expect(agent.paste?.text).toBe(text.text);

    // ためたときは、対象の worktree の送り先として覚える。自分で選んでいなければ、前に選んだものを替えない
    const ref = { path: "a.ts", side: "work", from: 1, to: 1, text: "" } as const;
    repos.queueReview(repo.id, "/r-x", ref, "直す", { value: dest, chosen: false });
    expect(repos.reviews.destOf(repo.id, "/r-x")).toBe(dest);
    repos.queueReview(repo.id, "/r-x", ref, "直す", { value: "new:codex", chosen: true });
    repos.queueReview(repo.id, "/r-x", ref, "直す", { value: dest, chosen: false });
    expect(repos.reviews.destOf(repo.id, "/r-x")).toBe("new:codex");

    // 対象の worktree のエージェントを優先し、別のディストリビューションで動くものは出さない
    agent.distro = "Debian";
    expect(repos.agentTargets(repo.id, "/r-x").others.map((o) => o.term.id)).toEqual([shell.id]);
    agent.distro = "Ubuntu";
    repos.startAgent(repo.id, "/r-x", "codex", "codex 'x'");
    const own = repos.group(repo, "/r-x")!.terms.at(-1)!;
    expect(repos.agentTargets(repo.id, "/r-x").preferred?.id).toBe(own.id);
  });

  it("シェルで打って動かした CLI も、状態の知らせで名乗れば保存し、開き直したときに続きを出す", async () => {
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    const shell = repo.groups[0].terms[0];
    repos.setTermDistro(repo.id, "/r", shell.id, "Ubuntu");
    // 名乗らない知らせでは決めない
    repos.setStatus(repo.id, "/r", shell.id, { state: "idle", kind: null, app: null });
    expect(shell.cli).toBeNull();
    repos.setStatus(repo.id, "/r", shell.id, { state: "idle", kind: null, app: "claude-code" });
    // 同じシェルで別の CLI に替えたら替える
    repos.setStatus(repo.id, "/r", shell.id, { state: "working", kind: null, app: "codex" });
    // CLI を終えて知らせが消えても、最後に動かしていた CLI は残す
    repos.setStatus(repo.id, "/r", shell.id, null);
    expect(shell.cli).toBe("codex");
    const saved = repos.entries();

    const reopened = new Repos(fakeBackend());
    reopened.defaultDistro = "Ubuntu";
    await reopened.restore(saved.repos, saved.active, saved.layout);
    expect(reopened.list[0].groups[0].terms[0].resume).toMatchObject({ cli: "codex", several: false });
  });

  it("開き直したとき、前回エージェントを動かしていたターミナルに「前回の会話を続ける」を出し、入力したシェルなら新しいターミナルで続きから起動する", async () => {
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    repos.startAgent(repo.id, "/r", "claude", "claude '直して'");
    repos.startAgent(repo.id, "/r", "codex", "codex 'x'");
    repos.startAgent(repo.id, "/r", "codex", "codex 'y'");
    for (const t of repo.groups[0].terms) repos.setTermDistro(repo.id, "/r", t.id, "Ubuntu");
    const saved = repos.entries();
    const pane = saved.layout?.root && "pane" in saved.layout.root ? saved.layout.root.pane : null;
    expect(pane?.agents).toEqual([null, "claude", "codex", "codex"]);

    const reopened = new Repos(fakeBackend());
    reopened.defaultDistro = "Ubuntu";
    await reopened.restore(saved.repos, saved.active, saved.layout);
    const group = reopened.list[0].groups[0];
    const terms = [...group.terms];
    for (const t of terms) reopened.markTouched(reopened.list[0].id, "/r", t.id);
    expect(terms.map((t) => t.resume && { cli: t.resume.cli, several: t.resume.several })).toEqual([
      null,
      { cli: "claude", several: false },
      { cli: "codex", several: true },
      { cli: "codex", several: true },
    ]);

    // 押さずに閉じても、次に開き直したときにまた出す
    const again = reopened.entries();
    const againPane = again.layout?.root && "pane" in again.layout.root ? again.layout.root.pane : null;
    expect(againPane?.agents).toEqual([null, "claude", "codex", "codex"]);

    // 開き直したシェルには打ち込まず、新しいターミナルで起動する
    vi.useFakeTimers();
    reopened.resumeAgent(terms[1].id);
    const started = group.terms.at(-1)!;
    expect(started).toMatchObject({
      command: "claude --continue || exit $?",
      cli: "claude",
      presetName: "Claude Code",
    });
    // 動き出したと分かるまでは、元の案内を隠して残す（押した直後に閉じても保存される）
    expect(terms[1].resume).toMatchObject({ cli: "claude", pending: true });
    const pendingSave = reopened.entries();
    const pendingPane =
      pendingSave.layout?.root && "pane" in pendingSave.layout.root ? pendingSave.layout.root.pane : null;
    expect(pendingPane?.agents?.[1]).toBe("claude");
    // シェルを開いてもすぐには決めず、しばらく終わらなければ動き出したとみなす
    reopened.setTermDistro(reopened.list[0].id, "/r", started.id, "Ubuntu");
    expect(terms[1].resume).not.toBeNull();
    vi.advanceTimersByTime(15_000);
    expect(terms[1].resume).toBeNull();
    vi.useRealTimers();
    // 1 つを閉じても、残りが開く会話は変わらない（会話を選ぶ画面）
    reopened.dismissResume(terms[2].id);
    reopened.resumeAgent(terms[3].id);
    expect(group.terms.at(-1)?.command).toBe("codex resume || exit $?");
    const count = group.terms.length;
    reopened.resumeAgent(terms[0].id);
    expect(group.terms).toHaveLength(count);
    // 動き出す前に終わった（シェルを開いた後で wsl.exe が終わったときも）ら、元の案内を戻す
    const retry = terms[2];
    retry.resume = { cli: "codex", several: true, distro: "Ubuntu" };
    reopened.resumeAgent(retry.id);
    const failed = group.terms.at(-1)!;
    expect(retry.resume?.pending).toBe(true);
    reopened.setTermDistro(reopened.list[0].id, "/r", failed.id, "Ubuntu");
    reopened.markExited(reopened.list[0].id, "/r", failed.id);
    expect(retry.resume).toMatchObject({ cli: "codex", pending: false });

    // 動き出す前に手で閉じたときも、元の案内を戻す。押している間に保存しても、会話は 1 つと数える
    reopened.resumeAgent(retry.id);
    const closing = group.terms.at(-1)!;
    reopened.setTermDistro(reopened.list[0].id, "/r", closing.id, "Ubuntu");
    const midway = reopened.entries();
    const midwayPane = midway.layout?.root && "pane" in midway.layout.root ? midway.layout.root.pane : null;
    expect(midwayPane?.agents?.filter((a) => a === "codex")).toHaveLength(2);
    reopened.closeTerminal(closing.id);
    expect(retry.resume?.pending).toBe(false);

    // ディストリビューションが分からないときは出さない
    const unknown = new Repos(fakeBackend());
    await unknown.restore(saved.repos, saved.active, saved.layout);
    expect(unknown.list[0].groups[0].terms.some((t) => t.resume)).toBe(false);
  });

  it("何も入力していないシェルなら、前回の会話を同じタブの位置で続け、動き出す前に終わったら案内を戻す", async () => {
    repos.defaultDistro = "Ubuntu";
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    const pane = repos.focusedPane!;
    repos.addTerminal(pane.id);
    repos.addTerminal(pane.id);
    const [a, b, c] = repos.termsIn(pane);
    b.resume = { cli: "claude", several: false, distro: "Ubuntu" };
    const agents = () => {
      const root = repos.entries().layout?.root;
      return root && "pane" in root ? root.pane.agents : null;
    };

    repos.resumeAgent(b.id);
    const started = repos.termsIn(pane)[1];
    expect(repos.termsIn(pane).map((t) => t.id)).toEqual([a.id, started.id, c.id]);
    expect(started.id).not.toBe(b.id);
    expect(started.command).toBe("claude --continue || exit $?");
    expect(pane.activeTermId).toBe(started.id);
    expect(started.resume?.pending).toBe(true);
    expect(agents()).toEqual([null, "claude", null]);

    // 動き出す前に終わったら、終わったタブに案内を戻し、保存もする
    repos.markExited(repo.id, "/r", started.id);
    expect(started.resume?.pending).toBe(false);
    expect(agents()).toEqual([null, "claude", null]);
    expect(repos.localAgentCount("Ubuntu", "/r", "claude")).toBe(1);

    // もう 1 度押すと、終わったタブと置き換える（起動を待つ間に入力していても）。動き出したら案内を消す
    repos.markTouched(repo.id, "/r", started.id);
    repos.resumeAgent(started.id);
    const retried = repos.termsIn(pane)[1];
    expect(repos.termsIn(pane).map((t) => t.id)).toEqual([a.id, retried.id, c.id]);
    repos.setStatus(repo.id, "/r", retried.id, { state: "idle", kind: null, app: "claude-code" });
    expect(retried).toMatchObject({ resume: null, resumeFrom: null });
    expect(agents()).toEqual([null, "claude", null]);
    expectConsistent(repos);
  });

  it("worktree の片付けは、頼む前に状態を取り直して照らし合わせ、確かめたディストリビューションで CLI を起動する", async () => {
    const status = (over: Partial<RepoStatus & { kind: "repo" }> = {}) =>
      ({ ...withWorktree(false), distro: "Ubuntu", ...over }) as RepoStatus;
    vi.mocked(backend.repoStatus).mockResolvedValue(status());
    repos.defaultDistro = "Ubuntu";
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    const terms = () => repos.group(repo, "/r")!.terms.length;
    const before = terms();
    const target = { path: "/r-x", branch: "x", head: null, detached: false, distro: "Ubuntu", commonDir: "/r/.git" };
    await repos.askToCleanUp(repo.id, { ...target, path: "/r" }, "claude");
    expect(terms()).toBe(before);
    // 確かめている間に branch を切り替えた（取り直した状態で分かる）
    const worktrees = (withWorktree(false) as Extract<RepoStatus, { kind: "repo" }>).worktrees;
    const branched = (branch: string) => worktrees.map((w) => (w.path === "/r-x" ? { ...w, branch } : w));
    vi.mocked(backend.repoStatus).mockResolvedValue(status({ worktrees: branched("y") }));
    await repos.askToCleanUp(repo.id, target, "claude");
    expect(terms()).toBe(before);
    expect(repos.notice).toMatchObject({ error: true });
    // 制御文字を含む名前は、照らし合わせが通っても頼まない
    vi.mocked(backend.repoStatus).mockResolvedValue(status({ worktrees: branched("x\u2028y") }));
    repos.notice = null;
    await repos.askToCleanUp(repo.id, { ...target, branch: "x\u2028y" }, "claude");
    expect(terms()).toBe(before);
    expect(repos.notice).toMatchObject({ error: true });
    // 状態を取り直せなかったら（前の状態のままなので）頼まない（前の状態は照らし合わせが通るものにしておく）
    vi.mocked(backend.repoStatus).mockResolvedValue(status());
    await repos.refresh(repo.id);
    vi.mocked(backend.repoStatus).mockRejectedValueOnce(new Error("timeout"));
    await repos.askToCleanUp(repo.id, target, "claude");
    expect(terms()).toBe(before);
    // ディストリビューションの名前が分からなければ頼まない（ほかの条件はそろえておく）
    vi.mocked(backend.repoStatus).mockResolvedValue(status({ distro: "" }));
    repos.defaultDistro = null;
    await repos.askToCleanUp(repo.id, { ...target, distro: "" }, "claude");
    expect(terms()).toBe(before);
    repos.defaultDistro = "Ubuntu";
    vi.mocked(backend.repoStatus).mockResolvedValue(status());
    // branch に付いているのに名前を読めないもの（detached ではない）は頼まない
    vi.mocked(backend.repoStatus).mockResolvedValue(status({ worktrees: branched(null as unknown as string) }));
    await repos.askToCleanUp(repo.id, { ...target, branch: null }, "claude");
    expect(terms()).toBe(before);
    vi.mocked(backend.repoStatus).mockResolvedValue(status());
    // 確かめたときは detached だったのに、取り直すと branch に付いている（名前は読めない）なら頼まない
    const relinked = worktrees.map((w) => (w.path === "/r-x" ? { ...w, branch: null, detached: false } : w));
    vi.mocked(backend.repoStatus).mockResolvedValue(status({ worktrees: relinked }));
    await repos.askToCleanUp(repo.id, { ...target, branch: null, detached: true }, "claude");
    expect(terms()).toBe(before);
    // 別のリポジトリ（共通の .git が違う）なら頼まない
    vi.mocked(backend.repoStatus).mockResolvedValue(status());
    await repos.askToCleanUp(repo.id, { ...target, commonDir: "/other/.git" }, "claude");
    expect(terms()).toBe(before);
    await repos.askToCleanUp(repo.id, target, "claude");
    const agent = repos.group(repo, "/r")!.terms.at(-1)!;
    expect(agent.presetName).toBe("Claude Code");
    expect(agent.pinnedDistro).toBe("Ubuntu");
    expect(agent.command).toContain('"worktree":"/r-x"');
    expect(agent.command).toContain("git branch -d");
    expect(repos.notice).toMatchObject({ error: false });
  });

  it("区画の最後のターミナルを、足す場所が別の区画に替わる所に落としたら、元の区画にシェルを開かずに閉じる", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    const big = repos.focusedPane!;
    repos.selectWorktree(repo.id, "/r-x", true);
    const small = repos.focusedPane!;
    const moving = repos.termsIn(big)[0];
    // small に分けると狭すぎるので、足す場所は大きい big に替わる
    repos.paneRects = () =>
      new Map([
        [big.id, { x: 0, y: 0, w: 1000, h: 600 }],
        [small.id, { x: 0, y: 606, w: 200, h: 150 }],
      ]);
    expect(repos.dropZone(small.id, "center", { kind: "term", termId: moving.id })?.paneId).toBe(big.id);
    repos.drop(small.id, "center", { kind: "term", termId: moving.id });
    expect(repos.pane(big.id)).toBeUndefined();
    expect(repos.group(repo, "/r")!.terms).toHaveLength(1);
    expectConsistent(repos);
  });

  it("最初のコミットの前の worktree のファイルも、その worktree のものとして指示をためられる", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
    await repos.open({ distro: null, path: "/r" });
    expect(repos.worktreeOf(repos.list[0].id, "/r-x/new.txt")).toBe("/r-x");
    expect(repos.worktreeOf(repos.list[0].id, "/r/a.txt")).toBe("/r");
    expect(repos.worktreeOf(repos.list[0].id, "/elsewhere/a.txt")).toBeNull();
  });

  it("Windows のコマンドラインに入らない長さの依頼は、ターミナルを開く前に止める", async () => {
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    const before = repos.group(repo, "/r")!.terms.length;
    expect(repos.startAgent(repo.id, "/r", "claude", `claude '${"x".repeat(30_000)}'`)).toBe(false);
    expect(repos.group(repo, "/r")!.terms).toHaveLength(before);
    expect(repos.notice).toMatchObject({ error: true });
  });

  it("最大化している間にほかの区画を閉じても、閉じた区画のターミナルの新しい出力の印は残す", async () => {
    await repos.open({ distro: null, path: "/r" });
    const a = repos.focusedPane!;
    const hidden = repos.termsIn(a)[0];
    repos.splitPane(a.id, "right");
    const b = repos.focusedPane!;
    repos.toggleMaximize(b.id);
    repos.markOutput(repos.list[0].id, "/r", hidden.id);
    expect(hidden.unread).toBe(true);
    repos.closePane(a.id);
    expect(hidden.pane).toBeNull();
    expect(hidden.unread).toBe(true);
  });

  it("最大化しているときの枠は、元の並びで区画を足した後の場所に出す", async () => {
    await repos.open({ distro: null, path: "/r" });
    const a = repos.focusedPane!;
    repos.splitPane(a.id, "right");
    repos.areaSize = () => ({ w: 1006, h: 400 });
    expect(repos.previewInsert(a.id, "right")).toEqual({ x: 254.5, y: 0, w: 248.5, h: 400 });
  });

  it("前回の会話の案内は、区画をまたいで同じ CLI の数を数え、別のディストリビューション・消えた worktree では出さない", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    repos.startAgent(repo.id, "/r", "codex", "codex 'x'");
    const first = repos.focusedPane!;
    repos.splitPane(first.id, "right");
    const second = repos.focusedPane!;
    repos.addTerminal(second.id, "codex 'y'", "Codex CLI");
    for (const t of repos.group(repo, "/r")!.terms) repos.setTermDistro(repo.id, "/r", t.id, "Ubuntu");
    repos.selectWorktree(repo.id, "/r-x", true);
    repos.startAgent(repo.id, "/r-x", "claude", "claude 'z'");
    for (const t of repos.group(repo, "/r-x")!.terms) repos.setTermDistro(repo.id, "/r-x", t.id, "Ubuntu");
    const saved = repos.entries();

    // r-x は消え、メインの worktree で開き直す
    const backend2 = fakeBackend();
    vi.mocked(backend2.repoStatus).mockResolvedValue(withWorktree(null));
    const reopened = new Repos(backend2);
    reopened.defaultDistro = "Ubuntu";
    await reopened.restore(saved.repos, saved.active, saved.layout);
    const main = reopened.list[0].groups.find((g) => g.path === "/r")!;
    const codex = main.terms.filter((t) => t.resume?.cli === "codex");
    expect(codex).toHaveLength(2);
    expect(codex.every((t) => t.resume?.several)).toBe(true);
    expect(main.terms.some((t) => t.resume?.cli === "claude")).toBe(false);

    // 別のディストリビューションで開き直すときは出さない
    const other = new Repos(fakeBackend());
    other.defaultDistro = "Debian";
    await other.restore(saved.repos, saved.active, saved.layout);
    expect(other.list[0].groups.flatMap((g) => g.terms).some((t) => t.resume)).toBe(false);

    // 開けなかったときは案内を残す
    const term = codex[0];
    vi.mocked(backend2.repoStatus).mockResolvedValue({ kind: "no_dir" });
    await reopened.refresh(reopened.list[0].id);
    reopened.resumeAgent(term.id);
    expect(term.resume).not.toBeNull();
  });

  it("最大化している間に複数の区画をまとめて閉じても、閉じた区画のターミナルの印はどれも残す", async () => {
    await repos.open({ distro: null, path: "/r" });
    const a = repos.focusedPane!;
    const ta = repos.termsIn(a)[0];
    repos.splitPane(a.id, "right");
    const b = repos.focusedPane!;
    const tb = repos.termsIn(b)[0];
    repos.splitPane(b.id, "right");
    const c = repos.focusedPane!;
    repos.toggleMaximize(c.id);
    for (const t of [ta, tb]) repos.markOutput(repos.list[0].id, "/r", t.id);
    await closePanes(repos, [a, b]);
    expect(paneIds(repos.layout)).toEqual([c.id]);
    expect([ta.unread, tb.unread]).toEqual([true, true]);
  });

  it("区画の最後のターミナルをほかの区画の端に落とすときの枠は、元の区画が閉じた後の場所に出す", async () => {
    await repos.open({ distro: null, path: "/r" });
    const a = repos.focusedPane!;
    repos.splitPane(a.id, "right");
    const b = repos.focusedPane!;
    repos.areaSize = () => ({ w: 1006, h: 400 });
    const moving = repos.termsIn(b)[0];
    // b が閉じて a だけになり、その右半分に入る
    expect(repos.previewTermDrop(moving.id, a.id, a.id, "right")).toEqual({ x: 506, y: 0, w: 500, h: 400 });
    // 自分の区画の端なら、分けて元の区画に新しいシェルを開く（フォルダがある）
    expect(repos.previewTermDrop(moving.id, b.id, b.id, "bottom")).toEqual({ x: 506, y: 203, w: 500, h: 197 });
    // ポインターは a の上で、足す場所が b に替わったときは、b が閉じる（落としたときと同じ判定）
    expect(repos.previewTermDrop(moving.id, a.id, b.id, "bottom")).toEqual({ x: 506, y: 0, w: 500, h: 400 });
  });

  it("すべての区画をまとめて閉じても、残る最後の区画のターミナルは裏に回さない", async () => {
    await repos.open({ distro: null, path: "/r" });
    const a = repos.focusedPane!;
    repos.splitPane(a.id, "right");
    const b = repos.focusedPane!;
    const kept = repos.termsIn(b)[0];
    repos.closePanes([a.id, b.id]);
    expect(paneIds(repos.layout)).toEqual([b.id]);
    expect(kept.pane).toBe(b.id);
    expect(repos.pane(b.id)?.activeTermId).toBe(kept.id);
    expectConsistent(repos);
  });

  it("会話を選ぶ画面にするかは、同じ worktree のほかの区画のターミナルも数えて保存する", async () => {
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    const a = repos.focusedPane!;
    repos.addTerminal(a.id, "codex 'x'", "Codex CLI");
    repos.splitPane(a.id, "right");
    const b = repos.focusedPane!;
    repos.addTerminal(b.id, "codex 'y'", "Codex CLI");
    const saved = repos.entries();
    const root = saved.layout?.root;
    const panes = root && "children" in root ? root.children.map((c) => ("pane" in c ? c.pane : null)) : [];
    for (const p of panes) expect(p?.agentSeveral?.[p.agents?.indexOf("codex") ?? -1]).toBe(true);
    expect(repo.groups[0].terms.length).toBeGreaterThan(2);
  });

  it("区画のターミナルが上限を超えるときも、起動待ちのタブは続けられる会話の枠を取らない", async () => {
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    const pane = repos.focusedPane!;
    for (let i = 0; i < 15; i++) repos.addTerminal(pane.id, `claude '${i}'`, "Claude Code");
    const resumed = repos.termsIn(pane)[1];
    resumed.resume = { cli: "claude", several: false, distro: null };
    repos.markTouched(repo.id, "/r", resumed.id);
    repos.resumeAgent(resumed.id);
    // 起動待ちの間に、もう 1 つエージェントを開く
    repos.addTerminal(pane.id, "codex 'late'", "Codex CLI");
    expect(repos.termsIn(pane).length).toBeGreaterThan(16);
    const root = repos.entries().layout?.root;
    const saved = root && "pane" in root ? root.pane : null;
    expect(saved?.agents).toHaveLength(16);
    expect(saved?.agents).toContain("codex");
    expect(repo.groups.length).toBeGreaterThan(0);
  });

  it("worktree の作成を頼んだら、一覧に出るまで消さないメモを入れ、出た後に一覧から消えたらメモも消す", async () => {
    repos.defaultDistro = "Ubuntu";
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(null));
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    const request = {
      repoPath: "/r",
      path: "/r-x",
      branch: "x",
      source: { kind: "new", base: "main" },
      note: "  ログイン画面の\n不具合を直す ",
    } as const;
    /** エージェントを起動した最後のターミナルのシェルが開いた */
    const opened = (path: string, distro: string | null) => {
      const t = repos.group(repo, path)!.terms.at(-1)!;
      repos.setTermDistro(repo.id, path, t.id, distro);
    };
    // 動くディストリビューションが分からなければ書かない
    repos.askToCreateWorktree(repo.id, request, "claude");
    opened("/r", null);
    expect(repos.notes.list).toEqual([]);
    // 同じ場所に続けて頼んだら、遅れて開いた前の依頼のシェルでは書かない
    repos.askToCreateWorktree(repo.id, { ...request, note: "前の依頼" }, "claude");
    const earlier = repos.group(repo, "/r")!.terms.at(-1)!;
    repos.askToCreateWorktree(repo.id, request, "claude");
    // メモは CLI のシェルが開いて、動くディストリビューションが決まってから書く
    expect(repos.notes.list).toEqual([]);
    opened("/r", "Ubuntu");
    repos.setTermDistro(repo.id, "/r", earlier.id, "Ubuntu");
    expect(repos.noteOf(repo, "/r-x")).toBe("ログイン画面の 不具合を直す");
    expect(repos.notes.list[0]).toMatchObject({ distro: "Ubuntu", common_dir: "/r/.git", pending: true });

    // まだ作られていない間は、取り直しても消さない
    await repos.refresh(repo.id);
    expect(repos.noteOf(repo, "/r-x")).toBe("ログイン画面の 不具合を直す");

    // 一覧に出たら pending を外す。アプリから依頼を渡して起動しても、書いてあるメモは上書きしない
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
    await repos.refresh(repo.id);
    expect(repos.notes.list[0].pending).toBe(false);
    repos.askToResolve(repo.id, "/r-x", ["a.txt"], "codex");
    opened("/r-x", "Ubuntu");
    expect(repos.noteOf(repo, "/r-x")).toBe("ログイン画面の 不具合を直す");
    repos.askToResolve(repo.id, "/r", ["a.txt", "b.txt"], "codex");
    opened("/r", "Ubuntu");
    expect(repos.noteOf(repo, "/r")).not.toBe("");
    // CLI が状態を取ったのと別のディストリビューションで開いたら、書かない（共通の .git が別のリポジトリを指しうる）
    repos.askToResolve(repo.id, "/r", ["a.txt"], "codex");
    opened("/r", "Debian");
    expect(repos.notes.list.every((n) => n.distro === "Ubuntu")).toBe(true);

    // 一覧から消えたら、ターミナルが残っていてもメモを消す
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(null));
    await repos.refresh(repo.id);
    // 消えたかを取り直して確かめてから消す
    await vi.waitFor(() => expect(repos.noteOf(repo, "/r-x")).toBe(""));
    expect(repos.noteOf(repo, "/r")).not.toBe("");

    // 消えた worktree には書かない（書いている間に消えたものを残さない）
    expect(repos.setNote(repo.id, "/r-x", "戻さない")).toBe(false);
    expect(repos.noteOf(repo, "/r-x")).toBe("");

    // 書き始めた後に WSL の既定が変わっていたら、別のディストリビューションのメモに書かない
    expect(repos.setNote(repo.id, "/r", "取り違え", { distro: "Debian", commonDir: "/r/.git" })).toBe(false);

    // 手で書き直す・空にして消す
    repos.setNote(repo.id, "/r", "レビュー待ち", { distro: "Ubuntu", commonDir: "/r/.git" });
    expect(repos.noteOf(repo, "/r")).toBe("レビュー待ち");
    repos.setNote(repo.id, "/r", "  ");
    expect(repos.notes.list).toEqual([]);
  });

  it("消えた worktree の区画の最後のターミナルを自分の端に落としたら、元の区画にシェルを開かずに閉じる", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    repos.selectWorktree(repo.id, "/r-x", true);
    const pane = repos.focusedPane!;
    const term = repos.termsIn(pane)[0];
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(true));
    await repos.refresh(repo.id);

    repos.drop(pane.id, "right", { kind: "term", termId: term.id });
    expect(repos.pane(pane.id)).toBeUndefined();
    expect(repos.panes).toHaveLength(2);
    expect(repos.group(repo, "/r-x")?.terms).toEqual([term]);
    expect(repos.focusedPane?.path).toBe("/r-x");
    expectConsistent(repos);
  });

  it("prunable の worktree に裏のターミナルが残っていれば、下に区画を足してそれを出す", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    const top = repos.focusedPane!;
    repos.selectWorktree(repo.id, "/r-x");
    const left = repos.termsIn(top)[0];
    repos.selectWorktree(repo.id, "/r");
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(true));
    await repos.refresh(repo.id);

    repos.selectWorktree(repo.id, "/r-x", true);
    const below = repos.focusedPane!;
    expect(repos.panes).toHaveLength(2);
    expect(below.path).toBe("/r-x");
    expect(repos.termsIn(below)).toEqual([left]);
    expectConsistent(repos);
  });

  it("対応待ちへの移動と指示の貼り付けは、区画を足さずにその区画で裏のターミナルを出す", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(false));
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    const pane = repos.focusedPane!;
    const main = repos.termsIn(pane)[0];
    repos.selectWorktree(repo.id, "/r-x");
    const waiting = repos.termsIn(pane)[0];
    repos.selectWorktree(repo.id, "/r");
    expect(repos.termsIn(pane)).toEqual([main]);
    repos.setStatus(repo.id, "/r-x", waiting.id, { state: "blocked", kind: null, app: null });

    repos.jumpToBlockedTerminal(waiting.id);
    expect(repos.panes).toEqual([pane]);
    expect(pane.path).toBe("/r-x");
    expect(pane.activeTermId).toBe(waiting.id);

    repos.selectWorktree(repo.id, "/r");
    repos.pasteToTerminal(waiting.id, "指示");
    expect(repos.panes).toEqual([pane]);
    expect(pane.path).toBe("/r-x");
    expect(pane.activeTermId).toBe(waiting.id);
    expectConsistent(repos);
  });

  it("消えた worktree の区画にファイルのタブだけが残っていたら、タブを真ん中に落としてもファイルを出し続ける", async () => {
    vi.mocked(backend.repoStatus).mockImplementation(async (_distro, path) =>
      path === "/other" ? repoAt("/other") : withWorktree(false),
    );
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    repos.closeTerminal(repos.termsIn(repos.focusedPane!)[0].id);
    repos.selectWorktree(repo.id, "/r-x");
    const stale = repos.focusedPane!;
    repos.closeTerminal(repos.termsIn(stale)[0].id);
    repos.openFile("/r-x/a.txt", null, false, repo.id);
    const doc = stale.docs[0];
    await repos.open({ distro: null, path: "/other" });
    vi.mocked(backend.repoStatus).mockImplementation(async (_distro, path) =>
      path === "/other" ? repoAt("/other") : withWorktree(null),
    );
    await repos.refresh(repo.id);

    repos.drop(stale.id, "center", { kind: "worktree", repoId: repo.id, path: repo.selected, tab: true });
    expect(repos.panes).toHaveLength(2);
    expect(repos.focusedPaneId).toBe(stale.id);
    expect(stale.path).toBe("/r");
    expect(stale.docs).toEqual([doc]);
    expect(stale.activeDocId).toBe(doc.id);
    expect(repos.termsIn(stale)).toHaveLength(0);
    expect(repos.group(repo, "/r-x")?.terms ?? []).toHaveLength(0);
    expectConsistent(repos);
  });

  it("保存した後に消えた worktree の区画は、開き直すときにメインの worktree で開く", async () => {
    for (const gone of [null, true]) {
      backend = fakeBackend();
      repos = new Repos(backend);
      vi.mocked(backend.repoStatus).mockResolvedValue(withWorktree(gone));
      const saved = {
        root: {
          dir: "row",
          sizes: [1, 1],
          children: [
            { pane: { repo: 0, path: "/r", terms: 1 } },
            { pane: { repo: 0, path: "/r-x", terms: 2, docs: [{ kind: "file", path: "/r-x/a.txt" }], activeDoc: 0 } },
          ],
        },
        focused: 1,
      } as unknown as Parameters<ReposT["restore"]>[2];
      await repos.restore([{ distro: null, path: "/r", selected: "/r-x" }], 0, saved);
      const repo = repos.list[0];
      expect(repos.panes.map((p) => p.path)).toEqual(["/r", "/r"]);
      // 消えた場所ではターミナルを開かない
      expect(repos.group(repo, "/r-x")?.terms ?? []).toHaveLength(0);
      expect(repos.termsIn(repos.panes[1])).toHaveLength(2);
      expect(repos.panes[1].docs.map((d) => d.path)).toEqual(["/r-x/a.txt"]);
      expect(repo.selected).toBe("/r");
      expectConsistent(repos);
    }
  });

  it("消えた worktree から戻るときは、同じリポジトリのほかの worktree の区画より先にメインの worktree を出す", async () => {
    const status = (gone: boolean): RepoStatus => {
      const base = withWorktree(false);
      if (base.kind !== "repo") throw new Error("repo");
      const y = { ...base.worktrees[0], path: "/r-y", is_main: false, branch: "y" };
      const worktrees = [...base.worktrees.filter((w) => !gone || w.path !== "/r-x"), y];
      return { ...base, worktrees };
    };
    vi.mocked(backend.repoStatus).mockResolvedValue(status(false));
    await repos.open({ distro: null, path: "/r" });
    const repo = repos.list[0];
    repos.selectWorktree(repo.id, "/r-x");
    const stale = repos.focusedPane!;
    repos.closeTerminal(repos.termsIn(stale)[0].id);
    repos.drop(stale.id, "right", { kind: "worktree", repoId: repo.id, path: "/r-y" });
    const y = repos.focusedPane!;
    expect(y.path).toBe("/r-y");
    repos.focusPane(stale.id);
    expect(repo.selected).toBe("/r-x");
    vi.mocked(backend.repoStatus).mockResolvedValue(status(true));
    await repos.refresh(repo.id);

    repos.select(repo.id);
    expect(repos.focusedPaneId).toBe(stale.id);
    expect(stale.path).toBe("/r");
    expect(y.path).toBe("/r-y");
    expectConsistent(repos);
  });

  it("消えた worktree の最後の区画に残ったほかのリポジトリのタブを、リポジトリごと閉じたら、メインの worktree に出し直す", async () => {
    vi.mocked(backend.repoStatus).mockImplementation(async (_distro, path) =>
      path === "/other" ? repoAt("/other") : withWorktree(false),
    );
    await repos.open({ distro: null, path: "/r" });
    await repos.open({ distro: null, path: "/other" });
    const [repo, other] = repos.list;
    repos.select(repo.id);
    repos.selectWorktree(repo.id, "/r-x");
    const pane = repos.focusedPane!;
    for (const p of repos.panes.filter((p) => p !== pane)) repos.closePane(p.id);
    // ターミナルを閉じて空にしてから開くと、ファイルはこの区画に入る
    repos.closeTerminal(repos.termsIn(pane)[0].id);
    repos.openFile("/other/a.txt", null, false, other.id);
    expect(repos.panes).toEqual([pane]);
    expect(pane.docs).toHaveLength(1);

    vi.mocked(backend.repoStatus).mockImplementation(async (_distro, path) =>
      path === "/other" ? repoAt("/other") : withWorktree(null),
    );
    await repos.refresh(repo.id);
    // ファイルのタブが残っているうちは、消えた worktree のまま
    expect(pane.path).toBe("/r-x");
    repos.closeRepo(other.id);
    expect(repos.panes).toEqual([pane]);
    expect(pane.path).toBe("/r");
    expectConsistent(repos);
  });

  it("保存した区画の並びに壊れた要素があっても、残りを開き直す", async () => {
    const saved = {
      root: {
        dir: "row",
        sizes: [1, 1, 1],
        children: [null, { pane: { repo: 0, path: "/a" } }, { pane: null }, 3],
      },
      focused: 0,
    } as unknown as Parameters<ReposT["restore"]>[2];
    await repos.restore([{ distro: null, path: "/a", selected: null }], 0, saved);
    expect(repos.panes.map((p) => p.path)).toEqual(["/a"]);
    expectConsistent(repos);
  });

  it("開けない区画を除いても、保存したときにフォーカスしていた区画に戻す", async () => {
    const saved = {
      root: {
        dir: "row",
        sizes: [1, 1, 1],
        children: [
          { pane: { repo: 0, path: "/a" } },
          { pane: { repo: 9, path: "/x" } },
          { pane: { repo: 1, path: "/b" } },
        ],
      },
      focused: 2,
    } as unknown as Parameters<ReposT["restore"]>[2];
    await repos.restore(
      [
        { distro: null, path: "/a", selected: null },
        { distro: null, path: "/b", selected: null },
      ],
      0,
      saved,
    );
    expect(repos.panes.map((p) => p.path)).toEqual(["/a", "/b"]);
    expect(repos.focusedPane?.path).toBe("/b");
    expectConsistent(repos);
  });
  it("差分のタブは比べる相手を覚え、同じファイルを開き直すと相手を替え、保存して開き直しても残す", async () => {
    await repos.open({ distro: null, path: "/a" });
    const change = {
      path: "x.ts",
      orig: null,
      kind: "M" as const,
      staged: false,
      display_only: false,
      submodule: false,
    };
    const base = { rev: "c".repeat(40), label: "origin/main" };
    repos.openDiff("/a", change, false, base);
    const docs = () => repos.panes.flatMap((p) => p.docs);
    expect(docs()).toMatchObject([{ kind: "diff", path: "x.ts", base }]);

    const saved = repos.entries();
    const reopened = new Repos(fakeBackend());
    await reopened.restore(saved.repos, saved.active, saved.layout);
    expect(reopened.panes.flatMap((p) => p.docs)).toMatchObject([{ kind: "diff", path: "x.ts", base }]);

    repos.openDiff("/a", change, false, null);
    expect(docs()).toMatchObject([{ kind: "diff", path: "x.ts", base: null }]);
    expectConsistent(repos);
  });
});
