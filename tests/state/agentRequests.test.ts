import { describe, expect, it, vi } from "vitest";
import { askCommit, askReview } from "$lib/state/agentRequests";
import { answerConfirm, confirmRequest } from "$lib/state/confirm.svelte";
import type { Repos } from "$lib/state/repos.svelte";

vi.mock("$lib/i18n/i18n.svelte", () => ({
  tr: (s: string, ...v: unknown[]) => s.replace(/\{(\d+)\}/g, (_, i) => String(v[Number(i)])),
}));

/** 確認が出るのを待ち、追加の指示を書いて進める（書かなければ入れておいたもののまま）。入れておいた文字を返す */
async function answer(text?: string): Promise<string | null> {
  await vi.waitFor(() => expect(confirmRequest()).not.toBeNull());
  const request = confirmRequest()!;
  const initial = request.input;
  if (text !== undefined) request.input = text;
  answerConfirm(true);
  return initial;
}

describe("変更のレビューを頼む", () => {
  const prefs = { agentCli: "claude" as const, setAgentCli: vi.fn() };

  it("シェルが開いたら追加の指示は残さず、開くまで（開けなかったとき）は次に入れておく", async () => {
    let opened: (() => void) | null = null;
    const repos = {
      askToReview: vi.fn<Repos["askToReview"]>((...args) => {
        opened = args[5] ?? null;
        return true;
      }),
      distroName: () => "Ubuntu",
      askChiefToReview: vi.fn(),
    };
    let done = askReview(repos, prefs, 1, "/w", null, 2);
    expect(await answer("チケットの説明")).toBe("");
    await done;
    expect(repos.askToReview).toHaveBeenCalledWith(1, "/w", null, "チケットの説明", "claude", expect.any(Function));

    // シェルが開く前（開けなかった）なので、書き直さずに頼み直せる
    const first = opened!;
    done = askReview(repos, prefs, 1, "/w", null, 2);
    expect(await answer()).toBe("チケットの説明");
    await done;

    // 最初の分が開いても、同じ文で頼み直した分は残す
    first();
    done = askReview(repos, prefs, 1, "/w", null, 2);
    expect(await answer()).toBe("チケットの説明");
    await done;

    // 頼み直した分が開いたので、次は空から
    opened!();
    done = askReview(repos, prefs, 1, "/w", null, 2);
    expect(await answer()).toBe("");
    await done;
  });

  it("キャンセルしたら、頼めなかったときに残したものも消す", async () => {
    const repos = {
      askToReview: vi.fn<Repos["askToReview"]>(() => false),
      distroName: () => "Ubuntu",
      askChiefToReview: vi.fn(),
    };
    let done = askReview(repos, prefs, 2, "/w", null, 1);
    await answer("前の指示");
    await done;

    done = askReview(repos, prefs, 2, "/w", null, 1);
    await vi.waitFor(() => expect(confirmRequest()?.input).toBe("前の指示"));
    answerConfirm(false);
    await done;

    done = askReview(repos, prefs, 2, "/w", null, 1);
    expect(await answer()).toBe("");
    await done;
  });
});

describe("レビューをチーフに頼む", () => {
  it("比較元と、チーフを起動する CLI を渡し、既定の CLI は変えない", async () => {
    const prefs = { agentCli: "codex" as const, setAgentCli: vi.fn() };
    const repos = {
      askToReview: vi.fn<Repos["askToReview"]>(() => true),
      askChiefToReview: vi.fn<Repos["askChiefToReview"]>(async () => true),
      distroName: () => "Ubuntu",
    };
    const done = askReview(repos, prefs, 4, "/w", { rev: "abc", label: "origin/main" }, 1);
    await vi.waitFor(() => expect(confirmRequest()).not.toBeNull());
    confirmRequest()!.choices!.value = "chief";
    await answer("境界条件も");
    await done;
    expect(repos.askChiefToReview).toHaveBeenCalledWith(4, "/w", "abc", "境界条件も", "codex", expect.any(Function));
    expect(repos.askToReview).not.toHaveBeenCalled();
    expect(prefs.setAgentCli).not.toHaveBeenCalled();
  });
});

describe("コミットを頼む", () => {
  const prefs = { agentCli: "codex" as const, setAgentCli: vi.fn() };

  it("追加の指示はレビューと別に残し、頼む CLI と指示を渡す", async () => {
    const review = {
      askToReview: vi.fn<Repos["askToReview"]>(() => false),
      distroName: () => "Ubuntu",
      askChiefToReview: vi.fn(),
    };
    let done = askReview(review, prefs, 3, "/w", null, 1);
    await answer("レビューの指示");
    await done;

    const repos = {
      askToCommit: vi.fn<Repos["askToCommit"]>(async () => false),
      distroName: () => "Ubuntu",
      askChiefToReview: vi.fn(),
    };
    const confirmed = { branch: "main", head: "a".repeat(40) };
    done = askCommit(repos, prefs, 3, "/w", confirmed, 4);
    // レビューの指示は入れない
    expect(await answer("ABC-123 を入れる")).toBe("");
    await done;
    expect(repos.askToCommit).toHaveBeenCalledWith(
      3,
      "/w",
      confirmed,
      "ABC-123 を入れる",
      "codex",
      expect.any(Function),
    );
    // 頼めなかったので、次は入れておく。タブを開き直しても（id が変わっても）同じ worktree なら入れておく
    done = askCommit(repos, prefs, 9, "/w", confirmed, 4);
    expect(await answer()).toBe("ABC-123 を入れる");
    await done;
  });
});
