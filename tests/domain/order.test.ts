import { describe, expect, it } from "vitest";
import { keepOrder } from "$lib/domain/order";

describe("並びを保つ", () => {
  const key = (s: string) => s;

  it("覚えた並びのとおりに並べ、増えたものは後ろ、消えたものは除く", () => {
    expect(keepOrder(["c", "a", "new", "b"], ["a", "gone", "b", "c"], key)).toEqual(["a", "b", "c", "new"]);
  });

  it("覚えた並びが空なら、そのままの順", () => {
    expect(keepOrder(["b", "a"], [], key)).toEqual(["b", "a"]);
  });
});
