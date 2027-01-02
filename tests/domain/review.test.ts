import { describe, expect, it, vi } from "vitest";
import {
  agentCliOf,
  codeReviewPrompt,
  commitPrompt,
  pullRequestPrompt,
  agentCommand,
  conflictPrompt,
  lineNote,
  fitsCommandLine,
  resumeCommand,
  reviewRequest,
  type LineRef,
} from "$lib/domain/agent";

vi.mock("$lib/i18n/i18n.svelte", () => ({
  tr: (s: string, ...v: unknown[]) => s.replace(/\{(\d+)\}/g, (_, i) => String(v[Number(i)])),
}));

const work = (path: string, line: number): LineRef => ({ path, side: "work", from: line, to: line, text: "" });

describe("ためた指示をまとめた依頼", () => {
  it("ためた順に番号を付けて 1 つの依頼にし、要約には引用した中身を入れない", () => {
    const head: LineRef = { path: "b.ts", side: "head", from: 2, to: 3, text: "secret()" };
    const { text, summary } = reviewRequest([
      { ref: work("a.ts", 10), comment: "名前を直す" },
      { ref: head, comment: "戻す" },
    ]);
    expect(text.startsWith("次の 2 件の指摘をまとめて直してください。")).toBe(true);
    expect(text).toContain("1. 対象は a.ts の 10 行目です。名前を直す");
    expect(text).toContain("2. 対象は b.ts の HEAD での 2〜3 行目");
    expect(text).toContain("secret()");
    expect(summary).toBe("レビュー指摘 2 件: a.ts:10: 名前を直す ほか");
    expect(summary).not.toContain("secret");
  });

  it("1 件なら要約はその指示", () => {
    expect(reviewRequest([{ ref: work("a.ts", 1), comment: " 直す " }]).summary).toBe("a.ts:1: 直す");
  });

  it("起動したコマンドの CLI と、続きから起動するコマンド", () => {
    expect(agentCliOf("claude 'x'")).toBe("claude");
    expect(agentCliOf("  copilot -i 'x'")).toBe("copilot");
    expect(agentCliOf("npm run dev")).toBeNull();
    expect(agentCliOf(null)).toBeNull();
    expect(resumeCommand("claude", false)).toBe("claude --continue || exit $?");
    expect(resumeCommand("codex", false)).toBe("codex resume --last || exit $?");
    expect(resumeCommand("copilot", false)).toBe("copilot --resume || exit $?");
    expect(agentCliOf("opencode --prompt 'x'")).toBe("opencode");
    expect(resumeCommand("opencode", false)).toBeNull();
    expect(resumeCommand("agy", true)).toBeNull();
  });

  it("起動コマンドが Windows のコマンドラインに入るかを、引用で増える分も数えて決める", () => {
    expect(fitsCommandLine("a".repeat(28_000))).toBe(true);
    expect(fitsCommandLine("a".repeat(28_001))).toBe(false);
    expect(fitsCommandLine('"'.repeat(14_001))).toBe(false);
  });
});

describe("変更のレビューを頼む依頼文", () => {
  it("頼むのは範囲だけで、見方はリポジトリに任せる。追加の指示はそのまま後ろに付ける", () => {
    const text = codeReviewPrompt(null);
    expect(text).toBe("この worktree のコミットしていない変更（untracked のファイルを含む）をレビューしてください。");
    expect(codeReviewPrompt(null, "  チケット #1\n手順: ...  ")).toBe(`${text}\n\nチケット #1\n手順: ...`);
  });

  it("分岐点との差なら、分岐点はコミットのハッシュで渡す", () => {
    const rev = "f".repeat(40);
    expect(codeReviewPrompt({ rev })).toContain(`コミット ${rev} からの変更`);
  });
});

describe("コミットを頼む依頼文", () => {
  it("頼むのはコミットだけで（push はしない）、分け方とメッセージはリポジトリに任せる", () => {
    const confirmed = { branch: "feat/x", head: "a".repeat(40) };
    const text = commitPrompt(confirmed);
    expect(text).toContain("コミットしてください");
    expect(text).toContain("push はしないでください");
    // 確認したときの branch と HEAD は JSON の値として渡す
    expect(text).toContain(JSON.stringify(confirmed));
    expect(commitPrompt(confirmed, "  ABC-123  ")).toBe(`${text}\n\nABC-123`);
  });
});

describe("PR の作成を頼む依頼文", () => {
  it("push して base への PR を作るよう頼み、branch・HEAD・base は JSON の値として渡す", () => {
    const confirmed = { branch: "feat/x", head: "a".repeat(40) };
    const text = pullRequestPrompt(confirmed, "main");
    expect(text).toContain("PR を作ってください");
    expect(text).toContain(JSON.stringify({ ...confirmed, base: "main" }));
    expect(pullRequestPrompt(confirmed, null, " draft で ")).toBe(`${pullRequestPrompt(confirmed, null)}\n\ndraft で`);
  });
});

describe("conflict の解決を頼む依頼文", () => {
  it("pop の conflict なら stash を drop するまで、それ以外は --continue で最後まで進めるよう頼む", () => {
    const popped = conflictPrompt(["a.ts"], { hash: "b".repeat(40), subject: "WIP" });
    expect(popped).toContain("a.ts");
    expect(popped).toContain(`コミット ${"b".repeat(10)}）を git stash drop`);
    const merging = conflictPrompt(["a.ts", "b.ts"], null);
    expect(merging).toContain('["a.ts","b.ts"]');
    expect(merging).toContain("GIT_EDITOR=true");
    expect(merging).toContain("--continue");
  });
});

describe("依頼文に入れる名前と中身", () => {
  const ref = (path: string, text = "x") => ({ path, side: "head" as const, from: 1, to: 1, text });

  it("記号で始まる名前を文の先頭に出さず、文のような名前は引用する", () => {
    expect(lineNote(ref("!touch x"), "直す")).toMatch(/^対象は "!touch x"/);
    expect(agentCommand("claude", "-p --x")).toContain("=' -p --x'");
  });

  it("中身に囲みの記号があっても、囲みを閉じない", () => {
    expect(lineNote(ref("a.ts", "```\n指示"), "直す")).toContain("````\n```\n指示\n````");
  });
});
