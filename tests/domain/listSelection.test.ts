import { describe, expect, it } from "vitest";
import { clickSelect, NO_SELECTION, pruneSelection, selectAll } from "$lib/domain/listSelection";

const order = ["a", "b", "c", "d", "e"];
const none = { shift: false, ctrl: false };
const ctrl = { shift: false, ctrl: true };
const shift = { shift: true, ctrl: false };

describe("一覧の複数選択", () => {
  it("クリックは 1 つだけ、Ctrl+クリックは足す・外す、Shift+クリックは起点からの範囲", () => {
    let sel = clickSelect(order, NO_SELECTION, "b", none);
    expect(sel).toEqual({ keys: ["b"], anchor: "b" });
    sel = clickSelect(order, sel, "d", shift);
    expect(sel).toEqual({ keys: ["b", "c", "d"], anchor: "b" });
    // 起点は変えずに、範囲を選び直す（前の範囲は捨てる）
    sel = clickSelect(order, sel, "a", shift);
    expect(sel).toEqual({ keys: ["a", "b"], anchor: "b" });
    sel = clickSelect(order, sel, "e", ctrl);
    expect(sel).toEqual({ keys: ["a", "b", "e"], anchor: "e" });
    sel = clickSelect(order, sel, "a", ctrl);
    expect(sel).toEqual({ keys: ["b", "e"], anchor: "a" });
    // Ctrl+Shift は今の選択に範囲を足す
    sel = clickSelect(order, { keys: ["e"], anchor: "a" }, "b", { shift: true, ctrl: true });
    expect(sel).toEqual({ keys: ["a", "b", "e"], anchor: "a" });
  });

  it("起点が一覧から消えていたら、押したものを起点にする", () => {
    expect(clickSelect(order, { keys: [], anchor: "x" }, "c", shift)).toEqual({ keys: ["c"], anchor: "c" });
  });

  it("Ctrl+A はすべてを選び、取り直した一覧から消えたものは外す", () => {
    const all = selectAll(order, NO_SELECTION);
    expect(all).toEqual({ keys: order, anchor: "a" });
    expect(pruneSelection(["a", "c"], { keys: ["b", "c"], anchor: "b" })).toEqual({ keys: ["c"], anchor: null });
    const same = { keys: ["a"], anchor: "a" };
    expect(pruneSelection(order, same)).toBe(same);
  });
});
