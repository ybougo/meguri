import { Chunk } from "@codemirror/merge";
import { Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { revertChanges } from "$lib/editor/changeGutter";
import { lineDiffConfig } from "$lib/editor/lineDiff";

/** 塊を後ろから 1 つずつ HEAD の内容に戻す */
function revertAll(a: Text, b: Text): string {
  let doc = b;
  for (const chunk of [...Chunk.build(a, b, lineDiffConfig)].reverse()) {
    for (const { from, to, insert } of [...revertChanges(chunk, a, "\n")].reverse()) {
      doc = doc.replace(from, to, Text.of(insert.split("\n")));
    }
  }
  return doc.toString();
}

describe("revertChanges", () => {
  it("空行の並びに空行を足した塊を戻すと、足した改行も消える", () => {
    const a = ["key: |", "  C", "  O", "", "  C"];
    const b = ["key: |", "  S", "  C", "  O", "", "  O", "  N", "", "", "  C", "  E"];
    expect(revertAll(Text.of(a), Text.of(b))).toBe(a.join("\n"));
  });

  it("空行の多い文書でも、塊をすべて戻すと HEAD の内容になる", () => {
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const words = ["", "", "", "", "C", "O", "S", "N", "  x"];
    for (let round = 0; round < 5000; round++) {
      const a = Array.from({ length: 1 + random(16) }, () => words[random(words.length)]);
      const b = a.flatMap((l) => {
        const r = random(5);
        if (r === 0) return [];
        if (r === 1) return [l, words[random(words.length)]];
        if (r === 2) return [words[random(words.length)]];
        return [l];
      });
      if (random(2)) b.unshift(words[random(words.length)]);
      const tb = Text.of(b.length ? b : [""]);
      expect(revertAll(Text.of(a), tb), JSON.stringify([a, b])).toBe(a.join("\n"));
    }
  });

  it("改行の文字をエディタの改行（CRLF など）で入れる", () => {
    const a = Text.of(["one", "two", "three"]);
    const b = Text.of(["one", "three"]);
    const inserts = Chunk.build(a, b, lineDiffConfig).flatMap((chunk) => revertChanges(chunk, a, "\r\n"));
    expect(inserts.map((c) => c.insert).join("")).toContain("\r\n");
    expect(inserts.map((c) => c.insert).join("")).not.toMatch(/[^\r]\n/);
  });
});
