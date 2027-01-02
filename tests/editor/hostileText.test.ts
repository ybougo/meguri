import { unifiedMergeView } from "@codemirror/merge";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { languageFor } from "$lib/editor/codeLanguages";
import { wholeLineStarts } from "$lib/editor/diffLines";
import { HIDDEN_CHARS } from "$lib/editor/editor";
import { lineDiff, lineDiffConfig } from "$lib/editor/lineDiff";

/** かかった時間（ミリ秒） */
function timed(run: () => unknown): number {
  const started = performance.now();
  run();
  return performance.now() - started;
}

describe("受け取ったファイルの中身で画面を固めない", () => {
  it("目印が 1 つずつしか見つからない文書でも、時間の上限で打ち切る", () => {
    const doc = (junk: string) => {
      const head: string[] = [];
      for (let k = 1; k <= 60_000; k++) head.push(`u${k}`, `u${k - 1}`, junk);
      return head.join("\n");
    };
    expect(timed(() => lineDiff(doc("x"), doc("y")))).toBeLessThan(5000);
  });

  it("閉じていない相互参照が続く行でも、色分けに時間をかけない", () => {
    const state = EditorState.create({ doc: "<".repeat(1_000_000), extensions: [languageFor("a.adoc")] });
    expect(timed(() => ensureSyntaxTree(state, state.doc.length, 10_000))).toBeLessThan(5000);
  });

  it("変化の多い塊に長い行があっても、まるごと変わった行を見分けるのに時間をかけない", () => {
    const pairs = Array.from({ length: 20_000 }, (_, i) => i);
    const head = pairs.map((i) => `a${i} same`).join("\n");
    const work = `${pairs.map((i) => `b${i} same`).join("\n")}\n${"z".repeat(200_000)}`;
    const state = EditorState.create({
      doc: work,
      extensions: [unifiedMergeView({ original: head, diffConfig: lineDiffConfig })],
    });
    expect(timed(() => wholeLineStarts(state))).toBeLessThan(2000);
  });

  it("見えない文字と文の向きを変える文字に印を付け、絵文字には付けない", () => {
    for (const c of ["\u200c", "\u202a", "\u2068", "\u2063", "\u{e0041}", "\u{e0100}", "\u3164"]) {
      expect(c.match(HIDDEN_CHARS), c.codePointAt(0)?.toString(16)).not.toBeNull();
    }
    expect("👨‍👩‍👧 ❤️ ふつうの文".match(HIDDEN_CHARS)).toBeNull();
  });
});
