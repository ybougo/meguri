import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RepoStatus } from "$lib/ipc/git";
import { Repos, type WorkspaceBackend } from "$lib/state/repos.svelte";

type ReposT = Repos;

/** バックエンドの代わり。どのフォルダも git でないフォルダとして返す */
function fakeBackend(): WorkspaceBackend {
  return {
    repoStatus: vi.fn(async (): Promise<RepoStatus> => ({ kind: "not_git" })),
    repoFetch: vi.fn(async () => {}),
    repoOp: vi.fn(async () => ""),
    openInGitKraken: vi.fn(async () => {}),
    gitChanges: vi.fn(async () => []),
    gitDiscard: vi.fn(async () => {}),
    revealInExplorer: vi.fn(async () => {}),
    writeText: vi.fn(async () => {}),
    alertUnseen: vi.fn(),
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

  it("フォルダを開くたびに右に区画を足し、それぞれにターミナルを開く", async () => {
    const { a, b } = await openTwo();
    expect(repos.panes.map((p) => p.repoId)).toEqual([a.id, b.id]);
    for (const p of repos.panes) expect(repos.termsIn(p)).toHaveLength(1);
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

  it(".git の中を開いたとき（作業ツリーのルートがない）は、メインの作業ツリーを選ぶ", async () => {
    vi.mocked(backend.repoStatus).mockResolvedValueOnce({
      kind: "repo",
      common_dir: "/r/.git",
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
        },
      ],
      branches: [],
      remote_branches: [],
      stashes: [],
    });
    await repos.open({ distro: null, path: "/r/.git" });
    expect(repos.list[0].path).toBe("/r");
    expect(repos.list[0].selected).toBe("/r");
    expect(repos.focusedPane?.path).toBe("/r");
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
    const change = { path: "x.ts", orig: null, kind: "M" as const, staged: false };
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
