import { describe, expect, it } from "vitest";
import type { RepoStatus } from "$lib/ipc/git";
import {
  cleanupPrompt,
  branchNameError,
  branchSource,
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
    { name: "origin/feat/y", remote: "origin", branch: "feat/y", commit: null },
    { name: "fork/feat/y", remote: "fork", branch: "feat/y", commit: null },
  ],
  stashes: [],
};

describe("worktree の作成", () => {
  it("作る場所の既定は、リポジトリの隣に branch 名を付けたもの", () => {
    expect(defaultWorktreePath("/r/app", "feat/x")).toBe("/r/app-feat-x");
    expect(defaultWorktreePath("/r/app/", " fix ")).toBe("/r/app-fix");
    expect(defaultWorktreePath("/r/app", "")).toBe("/r/app");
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
    expect(worktreePathError("/r/app-x")).toBeNull();
    expect(worktreePathError("r/app-x")).not.toBeNull();
    expect(worktreePathError("/r/a\nb")).not.toBeNull();
    // 状態を取るときに一覧から除くパスは、作っても出せないので止める
    expect(worktreePathError("/r/a\\b")).not.toBeNull();
    expect(worktreePathError("/r/x/../app")).not.toBeNull();
    expect(worktreePathError("/r/..app")).toBeNull();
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
    expect(prompt).toContain("/r/app-feat-z");
    expect(prompt).toContain("feat/z");
    expect(prompt).toContain("main");
    expect(prompt).toContain("DB は app_feat_z にする");
    const command = agentCommand("claude", prompt);
    expect(command.startsWith("claude '")).toBe(true);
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
