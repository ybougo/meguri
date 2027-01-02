import { describe, expect, it } from "vitest";
import type { RepoStatus } from "$lib/ipc/git";
import {
  baseChoices,
  baseError,
  baseOptions,
  trimInput,
  requestError,
  cleanupPrompt,
  branchNameError,
  branchSource,
  newBranchError,
  startError,
  startRef,
  defaultWorktreePath,
  normalizeWorktreePath,
  worktreePathError,
  worktreePrompt,
} from "$lib/domain/worktree";
import { agentCommand } from "$lib/domain/agent";

const status: RepoStatus = {
  kind: "repo",
  common_dir: "/r/app/.git",
  distro: "",
  toplevel: "/r/app",
  worktrees: [],
  branches: [
    {
      name: "main",
      upstream: null,
      upstream_gone: false,
      commit: null,
      worktree: "/r/app",
      merged: false,
      remote_gone: false,
    },
    {
      name: "feat/x",
      upstream: null,
      upstream_gone: false,
      commit: null,
      worktree: null,
      merged: false,
      remote_gone: false,
    },
  ],
  remote_branches: [
    { name: "origin/feat/y", remote: "origin", branch: "feat/y", commit: null, merged: false },
    { name: "fork/feat/y", remote: "fork", branch: "feat/y", commit: null, merged: false },
  ],
  default_branch: "refs/remotes/origin/main",
  stashes: [],
};

describe("worktree の作成", () => {
  it("作る場所の既定は、リポジトリの隣に branch 名を付けたもの", () => {
    expect(defaultWorktreePath("/r/app", "feat/x")).toBe("/r/app-feat-x");
    expect(defaultWorktreePath("/r/app/", " fix ")).toBe("/r/app-fix");
    expect(defaultWorktreePath("/r/app", "")).toBe("/r/app");
  });

  it("ほかの worktree があれば、いちばん多くが置かれているフォルダに合わせる", () => {
    const dedicated = ["/r/app.worktrees/a", "/r/app.worktrees/b/", "/tmp/x"];
    expect(defaultWorktreePath("/r/app", "feat/x", dedicated)).toBe("/r/app.worktrees/feat-x");
    // リポジトリの隣に置いていれば、隣に `<リポジトリ名>-<branch 名>`
    expect(defaultWorktreePath("/r/app", "feat/x", ["/r/app-a", "/r/app-b", "/w/c"])).toBe("/r/app-feat-x");
    // 同じ数なら先に出てきたもの
    expect(defaultWorktreePath("/r/app", "fix", ["/w/a", "/r/app-b"])).toBe("/w/fix");
    // ルートの直下も数える
    expect(defaultWorktreePath("/r/app", "fix", ["/app-a", "/app-b", "/w/c"])).toBe("/fix");
  });

  it("git が受け付けない branch 名と、絶対パスでない場所は止める", () => {
    expect(branchNameError("feat/x")).toBeNull();
    for (const bad of [
      "",
      "a b",
      "-a",
      "a..b",
      "a/",
      ".a",
      "a/.b",
      "a.lock",
      "a~1",
      "a:b",
      "@",
      "a@{1}",
      "HEAD",
      "test.lock/feature",
    ]) {
      expect(branchNameError(bad), bad).not.toBeNull();
    }
    // 新しく作る branch は、手元にある名前を止める（remote にだけあるものは作れる）
    expect(newBranchError(status, "feat/z")).toBeNull();
    expect(newBranchError(status, "feat/y")).toBeNull();
    expect(newBranchError(status, "feat/x")).toContain("feat/x");
    expect(newBranchError(status, "a b")).not.toBeNull();
    // 短い名前の branch は完全な ref 名にする（同じ名前の tag と取り違えない）
    expect(startRef(status, " main ")).toBe("refs/heads/main");
    expect(startRef(status, "fork/feat/y")).toBe("refs/remotes/fork/feat/y");
    expect(startRef(status, "refs/tags/v1")).toBe("refs/tags/v1");
    expect(startRef(status, "abc1234")).toBe("abc1234");
    expect(startError("refs/remotes/origin/main")).toBeNull();
    expect(startError(" refs/heads/main\t")).toBeNull();
    for (const bad of ["", "  ", "--detach", "-", "a b", "a\nb"]) expect(startError(bad), bad).not.toBeNull();
    expect(worktreePathError("/r/app-x")).toBeNull();
    expect(worktreePathError("r/app-x")).not.toBeNull();
    expect(worktreePathError("/r/a\nb")).not.toBeNull();
    // 状態を取るときに一覧から除くパスは、作っても出せないので止める
    expect(worktreePathError("/r/a\\b")).not.toBeNull();
    expect(worktreePathError("/r/x/../app")).not.toBeNull();
    expect(worktreePathError("/r/..app")).toBeNull();
    // 行・段落の区切りは起動コマンドで空白にされるので止める
    expect(worktreePathError("/r/a\u2028b")).not.toBeNull();
    expect(baseError("main")).toBeNull();
    expect(baseError("")).not.toBeNull();
    expect(baseError("ma\u2029in")).not.toBeNull();
    expect(baseError("ma\tin")).not.toBeNull();
    // 前後の空白を除く前に確かめる（末尾の区切りを除いてから確かめると見逃す）
    expect(baseError("main\u2028")).not.toBeNull();
    expect(baseError("  ")).not.toBeNull();
  });

  it("作成元をすぐ選べるものは、完全な ref 名で入れ、短い名前で見せる", () => {
    const w = (over: Record<string, unknown>) => ({ branch: "feat/x", head: "abcdef1234", ...over }) as never;
    expect(baseChoices("refs/remotes/origin/main", w({}))).toEqual([
      { value: "refs/remotes/origin/main", label: "origin/main", kind: "default" },
      { value: "refs/heads/feat/x", label: "feat/x", kind: "current" },
    ]);
    // 同じものは 1 つに。detached ならコミット
    expect(baseChoices("refs/heads/main", w({ branch: "main" }))).toHaveLength(1);
    expect(baseChoices(null, w({ branch: null }))).toEqual([
      { value: "abcdef1234", label: "abcdef1", kind: "current" },
    ]);
    // 短い名前が同じになるときは、どちらかを添える
    const same = baseChoices("refs/remotes/origin/main", w({ branch: "origin/main" }));
    expect(same.map((c) => c.value)).toEqual(["refs/remotes/origin/main", "refs/heads/origin/main"]);
    expect(new Set(same.map((c) => c.label)).size).toBe(2);
  });

  it("作成元の入力欄の候補も完全な ref 名で入れ、選んだ値は変えずに依頼文まで届く", () => {
    expect(baseOptions(status)).toContainEqual({ value: "refs/heads/main", label: "main" });
    expect(baseOptions(status)).toContainEqual({ value: "refs/remotes/fork/feat/y", label: "fork/feat/y" });
    // ノーブレークスペースは名前に使えるので残す（打ち間違いの空白とタブだけ除く）
    const chosen = "refs/heads/main\u00a0";
    expect(trimInput(` ${chosen}\t`)).toBe(chosen);
    const source = branchSource(status, "feat/z", trimInput(chosen));
    expect(source).toEqual({ kind: "new", base: chosen });
    const prompt = worktreePrompt({
      repoPath: "/r/app",
      path: "/w/z",
      branch: "feat/z",
      source: source as never,
      note: "",
    });
    expect(agentCommand("claude", prompt)).toContain(`"base":"${chosen}"`);
  });

  it("依頼文に入れる値のどれかが起動コマンドで変わってしまうなら頼まず、そうでなければ JSON がそのまま届く", () => {
    const req = {
      repoPath: "/r/app",
      path: "/r/app-x",
      branch: "x",
      source: { kind: "track", remote: "origin/x" },
      note: "",
    } as const;
    expect(requestError(req)).toBeNull();
    expect(agentCommand("claude", worktreePrompt(req))).toContain(
      JSON.stringify({ repository: "/r/app", worktree: "/r/app-x", branch: "x", remote: "origin/x" }),
    );
    expect(requestError({ ...req, source: { kind: "track", remote: "or\u2029igin/x" } })).not.toBeNull();
    expect(requestError({ ...req, repoPath: "/r/a\u2028pp" })).not.toBeNull();
    expect(requestError({ ...req, source: { kind: "new", base: "refs/heads/m\u0007" } })).not.toBeNull();
  });

  it("作る場所は、末尾や続いた / をそろえてから既存の worktree と比べる", () => {
    expect(normalizeWorktreePath(" /r/app/ ")).toBe("/r/app");
    expect(normalizeWorktreePath("/r//app//")).toBe("/r/app");
    expect(normalizeWorktreePath("/")).toBe("/");
    expect(normalizeWorktreePath("/r/./app/.")).toBe("/r/app");
    expect(normalizeWorktreePath("/./")).toBe("/");
  });

  it("手元の branch はそのまま使い、remote にだけあれば追跡し、どちらにもなければ新しく作る", () => {
    expect(branchSource(status, "feat/x", "main")).toEqual({ kind: "existing" });
    expect(branchSource(status, "feat/y", "main")).toEqual({ kind: "track", remote: "origin/feat/y" });
    // 同じ名前が複数の remote にあれば、remote の欄で選んだものを追跡する
    expect(branchSource(status, "feat/y", "main", "fork/feat/y")).toEqual({ kind: "track", remote: "fork/feat/y" });
    expect(branchSource(status, "feat/z", "main")).toEqual({ kind: "new", base: "main" });
    // ほかの worktree で使っている branch では作れない
    expect(typeof branchSource(status, "main", "main")).toBe("string");
  });

  it("依頼文には場所・branch・追加の指示を入れ、起動コマンドでは 1 つの引数になる", () => {
    const prompt = worktreePrompt({
      repoPath: "/r/app",
      path: "/r/app-feat-z",
      branch: "feat/z",
      source: { kind: "new", base: "main" },
      note: "DB は app_feat_z にする",
    });
    // 名前は JSON の値として渡す（文が入っていても指示として読ませない）
    expect(prompt).toContain(
      JSON.stringify({ repository: "/r/app", worktree: "/r/app-feat-z", branch: "feat/z", base: "main" }),
    );
    const tracked = worktreePrompt({
      repoPath: "/r/app",
      path: "/w/x",
      branch: "x",
      source: { kind: "track", remote: "origin/x" },
      note: "",
    });
    expect(tracked).toContain('"remote":"origin/x"');
    expect(tracked).not.toContain('"base"');
    expect(prompt).toContain("DB は app_feat_z にする");
    const command = agentCommand("claude", prompt);
    expect(command.startsWith("set +a; MEGURI_PROMPT='")).toBe(true);
    expect(command).not.toContain("\n");
  });

  it("片付けの依頼文は、消すものを JSON の値で渡し、detached なら branch を消すよう頼まない", () => {
    const named = cleanupPrompt("/r", "/r-x", "feat x", "a".repeat(40));
    expect(named).toContain('"worktree":"/r-x"');
    expect(named).toContain('"branch":"feat x"');
    expect(named).toContain("git branch -d");
    const detached = cleanupPrompt("/r", "/r-x", null, "a".repeat(40));
    expect(detached).toContain('"branch":null');
    expect(detached).not.toContain("git branch -d");
    // スクリプトに従うときも、branch を消すところは飛ばすよう頼む
    expect(detached).toContain("skip any branch deletion");
  });
});
