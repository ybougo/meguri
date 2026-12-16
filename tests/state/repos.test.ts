import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RepoStatus } from "$lib/ipc/git";
import { gitMissingText, Repos, type WorkspaceBackend } from "$lib/state/repos.svelte";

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

/** メインの作業ツリーだけを持つリポジトリの状態 */
function repoAt(root: string): RepoStatus {
  return {
    kind: "repo",
    common_dir: `${root}/.git`,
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
      },
    ],
    branches: [],
    remote_branches: [],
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
    repos.replaceWithDiff(debianDoc.id, "/d", { path: "same.txt", orig: null, kind: "D", staged: false });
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
