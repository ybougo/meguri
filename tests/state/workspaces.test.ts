import { describe, expect, it, vi } from "vitest";
import type { RepoStatus } from "$lib/ipc/git";
import type { AppSettings } from "$lib/ipc/settings";
import { Repos, termLabel, type WorkspaceBackend } from "$lib/state/repos.svelte";
import { Workspaces } from "$lib/state/workspaces.svelte";
import { paletteCommands } from "$lib/state/commandPalette";

// 明るさは画面（window）を使うので、コマンドの一覧の中身を調べるときは差し替える
vi.mock("$lib/state/theme.svelte", () => ({
  THEMES: ["system", "light", "dark"],
  getTheme: () => "system",
  setTheme: vi.fn(),
  themeLabel: (t: string) => t,
}));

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
    repoPullRequests: vi.fn(async () => null),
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

function newWorkspaces() {
  const workspaces = new Workspaces(() => new Repos(fakeBackend()));
  workspaces.setDefaults("Ubuntu", "/home/me");
  return workspaces;
}

/** 保存した設定（ワークスペースに関わるところ以外は既定値） */
function settings(part: Partial<AppSettings>): AppSettings {
  return {
    repos: [],
    active: null,
    layout: null,
    workspaces: [],
    workspace: null,
    language: "ja",
    theme: "system",
    fetch_interval_min: 0,
    terminal_font_size: 14,
    sidebar_mode: "branch",
    sidebar_hidden: false,
    sidebar_width: 300,
    diff_mode: "split",
    agent_cli: "claude",
    terminal_presets: [],
    worktree_notes: [],
    pins: [],
    ...part,
  };
}

/** メインの worktree（パスは使うところで入れる） */
const mainWorktree = {
  path: "",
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
};

const terms = (repos: Repos) => repos.list.flatMap((r) => r.groups.flatMap((g) => g.terms));

describe("ワークスペース", () => {
  it("新しいワークスペースに切り替えても、前のワークスペースのターミナルは裏で動き続ける", async () => {
    const workspaces = newWorkspaces();
    const first = workspaces.current;
    await first.open({ distro: null, path: "/a" });
    expect(terms(first)).toHaveLength(1);

    const created = workspaces.create();
    expect(workspaces.currentId).toBe(created.id);
    expect(workspaces.current).not.toBe(first);
    expect(workspaces.current.list).toHaveLength(0);
    expect(workspaces.opened.map((w) => w.repos)).toEqual([first, workspaces.current]);
    expect(terms(first).every((t) => !t.exited)).toBe(true);

    await workspaces.switchTo(workspaces.items[0].id);
    expect(workspaces.current).toBe(first);
  });

  it("名前を付けなければ、開いているリポジトリの名前をつないで出す", async () => {
    const workspaces = newWorkspaces();
    const ws = workspaces.currentWorkspace;
    expect(workspaces.displayName(ws)).toBe("Empty workspace");
    for (const path of ["/r/a", "/r/b", "/r/c", "/r/d"]) await workspaces.current.open({ distro: null, path });
    expect(workspaces.displayName(ws)).toBe("a + b + c + …");
    workspaces.rename(ws.id, "  仕事 A ");
    expect(workspaces.displayName(ws)).toBe("仕事 A");
    workspaces.rename(ws.id, "");
    expect(workspaces.displayName(ws)).toBe("a + b + c + …");
  });

  it("保存する形には全部のワークスペースを書き、今のものは repos・active・layout にも書く", async () => {
    const workspaces = newWorkspaces();
    await workspaces.current.open({ distro: null, path: "/a" });
    workspaces.rename(workspaces.currentWorkspace.id, "A");
    workspaces.create();
    await workspaces.current.open({ distro: null, path: "/b" });

    const saved = workspaces.entries();
    expect(saved.workspace).toBe(1);
    expect(saved.workspaces.map((w) => [w.name, w.repos.map((r) => r.path)])).toEqual([
      ["A", ["/a"]],
      ["", ["/b"]],
    ]);
    expect(saved.repos).toEqual(saved.workspaces[1].repos);
    expect(saved.layout).toEqual(saved.workspaces[1].layout);
  });

  it("開き直すときは今のワークスペースだけを開き、ほかは切り替えたときに保存した中身で開く", async () => {
    const workspaces = newWorkspaces();
    const layout = (path: string) => ({ root: { pane: { repo: 0, path, terms: 1, docs: [] } }, focused: 0 });
    await workspaces.restore(
      settings({
        workspaces: [
          {
            name: "A",
            repos: [{ distro: null, path: "/a", selected: null }],
            active: 0,
            layout: layout("/a"),
            chief: null,
          },
          {
            name: "B",
            repos: [{ distro: null, path: "/b", selected: null }],
            active: 0,
            layout: layout("/b"),
            chief: null,
          },
        ],
        workspace: 1,
      }),
    );
    expect(workspaces.displayName(workspaces.currentWorkspace)).toBe("B");
    expect(workspaces.opened.map((w) => w.name)).toEqual(["B"]);
    expect(workspaces.current.list.map((r) => r.path)).toEqual(["/b"]);

    // 開いていないワークスペースは、保存した中身のまま保存する
    expect(workspaces.entries().workspaces[0].layout).toEqual(layout("/a"));

    await workspaces.switchTo(workspaces.items[0].id);
    expect(workspaces.current.list.map((r) => r.path)).toEqual(["/a"]);
    expect(terms(workspaces.current)).toHaveLength(1);
    expect(workspaces.opened.map((w) => w.name)).toEqual(["A", "B"]);
  });

  it("設定を読み込む前に開いたものは、最後に表示していたワークスペースに残す", async () => {
    const workspaces = newWorkspaces();
    const initial = workspaces.currentWorkspace;
    const before = workspaces.current;
    await before.open({ distro: null, path: "/x" });
    const term = terms(before)[0];

    await workspaces.restore(
      settings({
        workspaces: [
          { name: "A", repos: [{ distro: null, path: "/a", selected: null }], active: 0, layout: null, chief: null },
          { name: "B", repos: [{ distro: null, path: "/b", selected: null }], active: 0, layout: null, chief: null },
        ],
        workspace: 1,
      }),
    );
    expect(workspaces.items.map((w) => w.name)).toEqual(["A", "B"]);
    expect(workspaces.currentWorkspace.id).toBe(initial.id);
    expect(workspaces.current).toBe(before);
    expect(workspaces.current.list.map((r) => r.path).sort()).toEqual(["/b", "/x"]);
    expect(terms(before)).toContain(term);
    expect(term.exited).toBe(false);
  });

  it("ワークスペースを持たない古い設定は、repos・active・layout を 1 つ目にする", async () => {
    const workspaces = newWorkspaces();
    await workspaces.restore(settings({ repos: [{ distro: null, path: "/a", selected: null }], active: 0 }));
    expect(workspaces.items).toHaveLength(1);
    expect(workspaces.current.list.map((r) => r.path)).toEqual(["/a"]);
  });

  it("今のワークスペースを閉じたら隣に切り替え、最後の 1 つは閉じない", async () => {
    const workspaces = newWorkspaces();
    const first = workspaces.currentWorkspace;
    const second = workspaces.create();
    workspaces.remove(second.id);
    expect(workspaces.items.map((w) => w.id)).toEqual([first.id]);
    expect(workspaces.currentId).toBe(first.id);
    workspaces.remove(first.id);
    expect(workspaces.items).toHaveLength(1);
  });

  it("裏に回したワークスペースでは、区画に出していたターミナルの出力も新しい出力として印を付け、戻ったら消す", async () => {
    const workspaces = newWorkspaces();
    const first = workspaces.current;
    await first.open({ distro: null, path: "/a" });
    const repo = first.list[0];
    const term = repo.groups[0].terms[0];
    first.markOutput(repo.id, repo.groups[0].path, term.id);
    expect(term.unread).toBe(false);

    workspaces.create();
    expect(first.visible(term)).toBe(false);
    first.markOutput(repo.id, repo.groups[0].path, term.id);
    expect(term.unread).toBe(true);

    await workspaces.switchTo(workspaces.items[0].id);
    expect(first.visible(term)).toBe(true);
    expect(term.unread).toBe(false);
  });

  it("同じリポジトリを複数のワークスペースで開いていても、自動 fetch は 1 回だけにして結果を両方に写す", async () => {
    const backend = fakeBackend();
    backend.repoStatus = vi.fn(async (): Promise<RepoStatus> => ({
      kind: "repo",
      common_dir: "/a/.git",
      distro: "",
      toplevel: "/a",
      worktrees: [],
      branches: [],
      remote_branches: [],
      default_branch: null,
      stashes: [],
    }));
    const workspaces = new Workspaces(() => new Repos(backend));
    workspaces.setDefaults("Ubuntu", "/home/me");
    const first = workspaces.current;
    await first.open({ distro: null, path: "/a" });
    workspaces.create();
    const second = workspaces.current;
    // 既定のディストリビューションを名前で書いても同じリポジトリ
    await second.open({ distro: "Ubuntu", path: "/a" });

    await workspaces.fetchDue(5);
    expect(backend.repoFetch).toHaveBeenCalledTimes(1);
    expect(first.list[0].fetchedAt).not.toBeNull();
    expect(second.list[0].fetchedAt).toBe(first.list[0].fetchedAt);

    // 間隔を過ぎていなければ、どちらも fetch しない
    await workspaces.fetchDue(5);
    expect(backend.repoFetch).toHaveBeenCalledTimes(1);

    // fetch した後に、別のワークスペースで同じリポジトリを開いても fetch し直さず、結果を写す
    workspaces.create();
    const third = workspaces.current;
    await third.open({ distro: null, path: "/a" });
    expect(third.list[0].fetchedAt).toBeNull();
    await workspaces.fetchDue(5);
    expect(backend.repoFetch).toHaveBeenCalledTimes(1);
    expect(third.list[0].fetchedAt).toBe(first.list[0].fetchedAt);

    // fetch の時刻が同じでも、後から届いた PR はほかのタブに写す（どのタブに届いても）
    const pr = { branch: "main", number: 1, url: "https://github.com/me/a/pull/1", title: "x", state: "open" } as const;
    third.list[0].pullRequests = [pr];
    third.list[0].pullRequestsSeq = 1_000_000;
    await workspaces.fetchDue(5);
    expect(backend.repoFetch).toHaveBeenCalledTimes(1);
    for (const r of [first, second, third]) expect(r.list[0].pullRequests).toEqual([pr]);

    // どれかのタブで fetch している最中なら、間隔を過ぎていてもほかのタブから fetch しない
    for (const r of [first, second, third]) r.list[0].fetchedAt = 0;
    third.list[0].fetching = true;
    await workspaces.fetchDue(5);
    expect(backend.repoFetch).toHaveBeenCalledTimes(1);
  });

  it("自動 fetch は同時に 3 つまで動かし、その間に間隔を 0（自動では fetch しない）にしたら、残りは fetch しない", async () => {
    const backend = fakeBackend();
    backend.repoStatus = vi.fn(async (_distro: string | null, path: string): Promise<RepoStatus> => ({
      kind: "repo",
      common_dir: `${path}/.git`,
      distro: "",
      toplevel: path,
      worktrees: [],
      branches: [],
      remote_branches: [],
      default_branch: null,
      stashes: [],
    }));
    const workspaces = new Workspaces(() => new Repos(backend));
    workspaces.setDefaults("Ubuntu", "/home/me");
    for (const path of ["/a", "/b", "/c", "/d", "/e"]) await workspaces.current.open({ distro: null, path });
    let interval = 5;
    const pending: (() => void)[] = [];
    backend.repoFetch = vi.fn(() => new Promise<boolean>((resolve) => pending.push(() => resolve(true))));
    const running = workspaces.fetchDue(() => interval);
    expect(backend.repoFetch).toHaveBeenCalledTimes(3);
    // 1 つ終われば次を始める
    pending[0]();
    await vi.waitFor(() => expect(backend.repoFetch).toHaveBeenCalledTimes(4));
    // 続いている間に次の周期が来ても、合わせて 3 つまで
    const next = workspaces.fetchDue(() => interval);
    await new Promise((resolve) => setTimeout(resolve));
    expect(backend.repoFetch).toHaveBeenCalledTimes(4);
    interval = 0;
    for (const finish of pending) finish();
    await Promise.all([running, next]);
    expect(backend.repoFetch).toHaveBeenCalledTimes(4);
  });

  it("先の fetch を待つ間に閉じたワークスペースのリポジトリは fetch しない", async () => {
    const backend = fakeBackend();
    backend.repoStatus = vi.fn(async (_distro: string | null, path: string): Promise<RepoStatus> => ({
      kind: "repo",
      common_dir: `${path}/.git`,
      distro: "",
      toplevel: path,
      worktrees: [],
      branches: [],
      remote_branches: [],
      default_branch: null,
      stashes: [],
    }));
    const pending: (() => void)[] = [];
    backend.repoFetch = vi.fn(() => new Promise<boolean>((resolve) => pending.push(() => resolve(true))));
    const workspaces = new Workspaces(() => new Repos(backend));
    workspaces.setDefaults("Ubuntu", "/home/me");
    for (const path of ["/a", "/c", "/d"]) await workspaces.current.open({ distro: null, path });
    const closing = workspaces.create();
    await workspaces.current.open({ distro: null, path: "/b" });

    const running = workspaces.fetchDue(5);
    await vi.waitFor(() => expect(backend.repoFetch).toHaveBeenCalledTimes(3));
    workspaces.remove(closing.id);
    for (const finish of pending) finish();
    await running;
    expect(vi.mocked(backend.repoFetch).mock.calls.map((c) => c[1])).toEqual(["/a", "/c", "/d"]);
  });

  it("fetch を始めたタブのワークスペースを閉じても、終わるまで残った側から fetch し直さず、終われば結果を写す", async () => {
    const backend = fakeBackend();
    backend.repoStatus = vi.fn(async (): Promise<RepoStatus> => ({
      kind: "repo",
      common_dir: "/a/.git",
      distro: "",
      toplevel: "/a",
      worktrees: [],
      branches: [],
      remote_branches: [],
      default_branch: null,
      stashes: [],
    }));
    let finish = () => {};
    backend.repoFetch = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = () => resolve(true);
        }),
    );
    const workspaces = new Workspaces(() => new Repos(backend));
    workspaces.setDefaults("Ubuntu", "/home/me");
    const starter = workspaces.currentWorkspace;
    await workspaces.current.open({ distro: null, path: "/a" });
    // いちばん新しく fetch したタブから fetch するので、閉じる側が fetch を始めるようにする
    workspaces.current.list[0].fetchedAt = 1;
    workspaces.create();
    const rest = workspaces.current;
    await rest.open({ distro: null, path: "/a" });

    const first = workspaces.fetchDue(5);
    await vi.waitFor(() => expect(backend.repoFetch).toHaveBeenCalledTimes(1));
    workspaces.remove(starter.id);
    // 次の周期: 始めたタブはもうないが、終わるまで fetch しない
    await workspaces.fetchDue(5);
    expect(backend.repoFetch).toHaveBeenCalledTimes(1);
    finish();
    await first;
    expect(rest.list[0].fetchedAt).toBeGreaterThan(1);
    await workspaces.fetchDue(5);
    expect(backend.repoFetch).toHaveBeenCalledTimes(1);
  });

  it("自動 fetch の結果は、終わった時点で同じリポジトリを開いているタブのうち、記録が古いものにだけ写す", async () => {
    const backend = fakeBackend();
    backend.repoStatus = vi.fn(async (): Promise<RepoStatus> => ({
      kind: "repo",
      common_dir: "/a/.git",
      distro: "",
      toplevel: "/a",
      worktrees: [],
      branches: [],
      remote_branches: [],
      default_branch: null,
      stashes: [],
    }));
    const pending: (() => void)[] = [];
    backend.repoFetch = vi.fn(() => new Promise<boolean>((resolve) => pending.push(() => resolve(true))));
    let clock = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    try {
      const workspaces = new Workspaces(() => new Repos(backend));
      workspaces.setDefaults("Ubuntu", "/home/me");
      const starter = workspaces.currentWorkspace;
      await workspaces.current.open({ distro: null, path: "/a" });
      workspaces.create();
      const manual = workspaces.current;
      await manual.open({ distro: null, path: "/a" });

      const auto = workspaces.fetchDue(5);
      await vi.waitFor(() => expect(backend.repoFetch).toHaveBeenCalledTimes(1));
      const autoAt = clock;
      // 自動 fetch の間に、別のワークスペースで手で fetch して先に終える
      clock += 1000;
      const byHand = manual.fetch(manual.list[0].id);
      await vi.waitFor(() => expect(backend.repoFetch).toHaveBeenCalledTimes(2));
      pending[1]();
      await byHand;
      // さらに別のワークスペースで同じリポジトリを開き、自動 fetch を始めたワークスペースを閉じる
      workspaces.create();
      const late = workspaces.current;
      await late.open({ distro: null, path: "/a" });
      workspaces.remove(starter.id);
      pending[0]();
      await auto;

      expect(manual.list[0].fetchedAt).toBe(autoAt + 1000);
      expect(late.list[0].fetchedAt).toBe(autoAt);
      // 結果が届いているので、間隔を過ぎるまで fetch し直さない
      await workspaces.fetchDue(5);
      expect(backend.repoFetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("対応待ちのターミナルはワークスペースをまたいで並べ、ほかのワークスペースのものに移ると切り替える", async () => {
    const workspaces = newWorkspaces();
    const first = workspaces.current;
    await first.open({ distro: null, path: "/a" });
    const repo = first.list[0];
    const term = repo.groups[0].terms[0];
    first.setStatus(repo.id, repo.groups[0].path, term.id, { state: "blocked", kind: "permission", app: null });

    workspaces.create();
    const blocked = workspaces.blockedTerminals;
    expect(blocked.map((b) => b.term.id)).toEqual([term.id]);
    expect(workspaces.mark(workspaces.items[0]).status?.state).toBe("blocked");

    workspaces.nextBlockedTerminal();
    expect(workspaces.current).toBe(first);
    expect(first.focusedPane?.activeTermId).toBe(term.id);
  });

  it("ターミナルの一覧は、ワークスペースをまたいですべてのターミナルを並べ、選ぶとそのワークスペースに切り替えて移る", async () => {
    const workspaces = newWorkspaces();
    const first = workspaces.current;
    await first.open({ distro: null, path: "/a" });
    const repo = first.list[0];
    const term = repo.groups[0].terms[0];
    first.markOutput(repo.id, repo.groups[0].path, term.id);
    expect(term.lastOutput).not.toBeNull();
    // 移る先は、選んでいない終わったタブ（ワークスペースを切り替えるだけでは表に出ない）
    first.addTerminal(first.focusedPaneId);
    first.markExited(repo.id, repo.groups[0].path, term.id);
    expect(first.focusedPane?.activeTermId).not.toBe(term.id);

    const second = workspaces.create();
    await workspaces.current.open({ distro: null, path: "/b" });
    const all = workspaces.terminals;
    expect(all).toHaveLength(3);
    const target = all.find((t) => t.term.id === term.id)!;
    // ほかのワークスペースのものは、ワークスペースの名前を前に付ける
    expect(workspaces.terminalLabel(target)).toBe(`a › a › a › ${termLabel(term)}`);

    workspaces.jumpToTerminal(target);
    expect(workspaces.currentId).not.toBe(second.id);
    expect(workspaces.current).toBe(first);
    expect(first.focusedPane?.activeTermId).toBe(term.id);
    expect(workspaces.terminalLabel(target)).toBe(`a › a › ${termLabel(term)}`);
  });

  it("worktree のメモは、ほかのワークスペースで取り直した一覧にも合わせ、そこで消えた worktree には書かない", async () => {
    const backend = fakeBackend();
    const wt = (path: string) => ({
      path,
      is_main: path === "/a",
      detached: false,
      bare: false,
      prunable: false,
      locked: false,
      branch: path === "/a" ? "main" : "x",
      head: null,
      commit: null,
      upstream: null,
      dirty: 0,
      filters_off: false,
    });
    let paths = ["/a"];
    backend.repoStatus = vi.fn(async (): Promise<RepoStatus> => ({
      kind: "repo",
      common_dir: "/a/.git",
      distro: "",
      toplevel: "/a",
      worktrees: paths.map(wt),
      branches: [],
      remote_branches: [],
      default_branch: null,
      stashes: [],
    }));
    const workspaces = new Workspaces(() => new Repos(backend));
    workspaces.setDefaults("Ubuntu", "/home/me");
    const first = workspaces.current;
    await first.open({ distro: null, path: "/a" });
    first.askToCreateWorktree(
      first.list[0].id,
      { repoPath: "/a", path: "/a-x", branch: "x", source: { kind: "new", base: "main" }, note: "" },
      "claude",
    );
    const agent = first.list[0].groups[0].terms.at(-1)!;
    first.setTermDistro(first.list[0].id, "/a", agent.id, "Ubuntu");
    expect(workspaces.notes.list).toMatchObject([{ path: "/a-x", text: "x", pending: true }]);

    // ほかのワークスペースで、作った worktree が一覧に出た
    workspaces.create();
    const second = workspaces.current;
    paths = ["/a", "/a-x"];
    await second.open({ distro: null, path: "/a" });
    expect(workspaces.notes.list[0].pending).toBe(false);

    // 消えた後に、前と同じ一覧を受け取った最初のワークスペースでも照らし合わせて消す
    paths = ["/a"];
    await first.refresh(first.list[0].id);
    await vi.waitFor(() => expect(workspaces.notes.list).toEqual([]));

    // 古い一覧のままのワークスペースから書いても、消えた worktree のメモは戻さない
    expect(second.list[0].status?.kind === "repo" && second.list[0].status.worktrees).toHaveLength(2);
    expect(second.setNote(second.list[0].id, "/a-x", "戻さない")).toBe(false);
    // アプリから依頼を渡して起動したときの要約も入れない
    second.askToResolve(second.list[0].id, "/a-x", ["a.txt"], "codex");
    const resolver = second.group(second.list[0], "/a-x")?.terms.at(-1);
    if (resolver) second.setTermDistro(second.list[0].id, "/a-x", resolver.id, "Ubuntu");
    expect(workspaces.notes.list).toEqual([]);
  });

  it("メモは状態を取ったディストリビューションの名前で結び付け、名前が分からなければ空の名前で保存しない", async () => {
    const workspaces = new Workspaces(() => new Repos(fakeBackend()));
    const repos = workspaces.current;
    const status: RepoStatus = {
      kind: "repo",
      common_dir: "/a/.git",
      distro: "",
      toplevel: "/a",
      worktrees: [],
      branches: [],
      remote_branches: [],
      default_branch: null,
      stashes: [],
    };
    expect(repos.noteRepo({ distro: null, status })).toBeNull();
    expect(repos.noteRepo({ distro: "Debian", status })).toEqual({ distro: "Debian", commonDir: "/a/.git" });
    // 状態を取ったディストリビューションが分かれば、それを使う（アプリを開いたまま既定を変えても取り違えない）
    expect(repos.noteRepo({ distro: null, status: { ...status, distro: "Arch" } })).toEqual({
      distro: "Arch",
      commonDir: "/a/.git",
    });
  });

  it("別のワークスペースから同じ worktree に続けて頼んだときも、遅れて開いた前の依頼でメモを上書きしない", async () => {
    const backend = fakeBackend();
    backend.repoStatus = vi.fn(async (): Promise<RepoStatus> => ({
      kind: "repo",
      common_dir: "/a/.git",
      toplevel: "/a",
      distro: "Ubuntu",
      worktrees: [{ ...mainWorktree, path: "/a" }],
      branches: [],
      remote_branches: [],
      default_branch: null,
      stashes: [],
    }));
    const workspaces = new Workspaces(() => new Repos(backend));
    workspaces.setDefaults("Ubuntu", "/home/me");
    const first = workspaces.current;
    await first.open({ distro: null, path: "/a" });
    const request = (note: string) =>
      ({ repoPath: "/a", path: "/a-x", branch: "x", source: { kind: "new", base: "main" }, note }) as const;
    first.askToCreateWorktree(first.list[0].id, request("前の依頼"), "claude");
    const earlier = first.list[0].groups[0].terms.at(-1)!;
    workspaces.create();
    const second = workspaces.current;
    await second.open({ distro: null, path: "/a" });
    second.askToCreateWorktree(second.list[0].id, request("後の依頼"), "claude");
    const later = second.list[0].groups[0].terms.at(-1)!;
    second.setTermDistro(second.list[0].id, "/a", later.id, "Ubuntu");
    first.setTermDistro(first.list[0].id, "/a", earlier.id, "Ubuntu");
    expect(workspaces.notes.list).toMatchObject([{ path: "/a-x", text: "後の依頼" }]);
  });

  it("保存していない変更のあるファイルは、シンボリックリンクをたどった先のパスでも見分ける（裏のワークスペースのものも）", async () => {
    const workspaces = newWorkspaces();
    const first = workspaces.current;
    await first.open({ distro: null, path: "/a" });
    first.openFile("/a/link.txt", null, false, first.list[0].id);
    const doc = first.panes.flatMap((p) => p.docs)[0];
    first.setDocReal(doc.id, "/a/real.txt");
    first.setDocDirty(doc.id, true);
    workspaces.create();
    expect(workspaces.unsavedPaths("Debian")).toEqual([]);
    expect(workspaces.unsavedPaths("Ubuntu")).toEqual(["/a/link.txt", "/a/real.txt"]);
  });

  it("worktree で動いているターミナルは、状態を取れなかったタブや裏のワークスペースのものも数える", async () => {
    const workspaces = newWorkspaces();
    const first = workspaces.current;
    await first.open({ distro: null, path: "/a" });
    const repo = first.list[0];
    workspaces.create();
    const second = workspaces.current;
    await second.open({ distro: null, path: "/a" });
    expect(workspaces.runningTerminals(second.list[0], "/a", second)).toBe(2);
    first.markExited(repo.id, "/a", repo.groups[0].terms[0].id);
    expect(workspaces.runningTerminals(second.list[0], "/a", second)).toBe(1);
  });

  it("前回の会話を選ぶ画面にするかは、同じ worktree の同じ CLI をワークスペースをまたいで数えて保存する", async () => {
    const workspaces = newWorkspaces();
    const first = workspaces.current;
    await first.open({ distro: null, path: "/a" });
    first.startAgent(first.list[0].id, "/a", "codex", "codex 'x'");
    workspaces.create();
    const second = workspaces.current;
    await second.open({ distro: null, path: "/a" });
    second.startAgent(second.list[0].id, "/a", "codex", "codex 'y'");
    const pane = (repos: Repos) => {
      const root = repos.entries().layout?.root;
      return root && "pane" in root ? root.pane : null;
    };
    for (const repos of [first, second]) {
      const p = pane(repos)!;
      expect(p.agentSeveral?.[p.agents!.indexOf("codex")]).toBe(true);
    }
  });
});

describe("コマンドの一覧の中身", () => {
  it("キー操作・区画・ワークスペース・表示の操作を並べ、ワークスペースを選ぶと切り替わる", async () => {
    const workspaces = newWorkspaces();
    await workspaces.current.open({ distro: null, path: "/w" });
    workspaces.create();
    const runShortcut = vi.fn();
    const commands = paletteCommands({
      workspaces,
      repos: workspaces.current,
      runShortcut,
      branch: null,
      onsettings: vi.fn(),
      opensettings: vi.fn(),
    });
    const ids = new Set(commands.map((c) => c.id));
    expect(ids.size).toBe(commands.length);
    const newTerminal = commands.find((c) => c.id === "shortcut:newTerminal")!;
    expect(newTerminal.keys).toBe("Ctrl+Shift+T");
    newTerminal.run();
    expect(runShortcut).toHaveBeenCalledWith("newTerminal");
    expect(commands.some((c) => c.id === "settings")).toBe(true);
    // 開いている区画がない（空のワークスペース）ので、区画が要るキー操作は押せない
    expect(commands.find((c) => c.id === "shortcut:quickOpen")?.disabled).toBe(true);
    expect(commands.find((c) => c.id === "shortcut:openFolder")?.disabled).toBe(false);
    expect(commands.some((c) => c.id.startsWith("theme:"))).toBe(true);
    const first = workspaces.items[0];
    // 裏のワークスペースの名前の行（今のものには ● が付く）
    const back = commands.find((c) => c.label === workspaces.displayName(first));
    expect(back).toBeDefined();
    back!.run();
    expect(workspaces.currentId).toBe(first.id);
  });
});
