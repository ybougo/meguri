import { describe, expect, it } from "vitest";
import { diffExcerpt } from "$lib/editor/diffExcerpt";

const head = "a\nold\nb\nc\ngone\nd\n";
const work = "a\nnew 1\nnew 2\nb\nc\nd\nadded\n";

describe("選んだ行の差分", () => {
  it("変えた行だけを選んでも、反対の側の行を添える", () => {
    expect(diffExcerpt(head, work, "work", 2, 3)).toBe("-old\n+new 1\n+new 2");
    expect(diffExcerpt(head, work, "head", 2, 2)).toBe("-old\n+new 1\n+new 2");
  });

  it("前後の変わっていない行と、範囲の中の消した行・足した行を順に出す", () => {
    expect(diffExcerpt(head, work, "work", 1, 7)).toBe(" a\n-old\n+new 1\n+new 2\n b\n c\n-gone\n d\n+added");
    expect(diffExcerpt(head, work, "head", 3, 6)).toBe(" b\n c\n-gone\n d");
  });

  it("変わっていない行だけなら、そのまま出す", () => {
    expect(diffExcerpt(head, work, "work", 4, 5)).toBe(" b\n c");
  });
});
