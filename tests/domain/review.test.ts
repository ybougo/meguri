import { describe, expect, it, vi } from "vitest";
import {
  agentCliOf,
  codeReviewPrompt,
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
    expect(text).toContain("1. a.ts の 10 行目について: 名前を直す");
    expect(text).toContain("2. b.ts の HEAD での 2〜3 行目");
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
  it("HEAD との差なら、コミットしていない変更を書き換えずにレビューするよう頼む", () => {
    const text = codeReviewPrompt(null);
    expect(text).toContain("git diff HEAD");
    expect(text).toContain("ファイルは書き換えず");
    expect(text).toContain("重要度");
    expect(text).not.toContain("参考にするもの");
    expect(codeReviewPrompt(null, " docs/a.md https://x/y ")).toContain(
      "先に読み、変更がそれに沿っているかも見てください）: docs/a.md https://x/y。",
    );
  });

  it("分岐点との差なら、分岐点のコミットを渡し、ブランチ名は JSON の値にする", () => {
    const rev = "f".repeat(40);
    const text = codeReviewPrompt({ rev, label: 'origin/"main"' });
    expect(text).toContain(`git diff ${rev}`);
    expect(text).toContain(JSON.stringify({ branch: 'origin/"main"' }));
  });
});
