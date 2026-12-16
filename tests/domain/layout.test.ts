import { describe, expect, it } from "vitest";
import { appendRight, insertPane, paneIds, removePane, zoneAt, type LayoutNode } from "$lib/domain/layout";

const pane = (id: number): LayoutNode => ({ kind: "pane", id });

/** 分割の大きさの割合が、どこでも合計 1 になっているか */
function sizesSumToOne(node: LayoutNode): boolean {
  if (node.kind === "pane") return true;
  const total = node.sizes.reduce((a, b) => a + b, 0);
  return Math.abs(total - 1) < 1e-9 && node.sizes.length === node.children.length && node.children.every(sizesSumToOne);
}

describe("区画の並び", () => {
  it("右端に足すと、横の分割なら子として足して同じ割合で縮める", () => {
    let root = appendRight(pane(1), 2);
    root = appendRight(root, 3);
    expect(paneIds(root)).toEqual([1, 2, 3]);
    expect(root.kind === "split" && root.sizes).toEqual([1 / 3, 1 / 3, 1 / 3]);
    expect(sizesSumToOne(root)).toBe(true);
  });

  it("同じ向きの分割の中に入れると兄弟になり、target の大きさを半分ずつにする", () => {
    const root = insertPane(appendRight(pane(1), 2), 2, "right", 3);
    expect(root.kind === "split" && root.children.length).toBe(3);
    expect(root.kind === "split" && root.sizes).toEqual([0.5, 0.25, 0.25]);
  });

  it("違う向きで入れると入れ子の分割になる", () => {
    const root = insertPane(appendRight(pane(1), 2), 1, "top", 3);
    expect(paneIds(root)).toEqual([3, 1, 2]);
    expect(sizesSumToOne(root)).toBe(true);
  });

  it("取り除くと、1 つになった分割は畳み、同じ向きの子は平らにする", () => {
    // [1 | [2 / 3]] から 3 を除く → [1 | 2]
    let root = insertPane(appendRight(pane(1), 2), 2, "bottom", 3);
    root = removePane(root, 3)!;
    expect(root).toEqual({ kind: "split", dir: "row", children: [pane(1), pane(2)], sizes: [0.5, 0.5] });
    expect(removePane(pane(1), 1)).toBeNull();
  });

  it("どんな順に足し引きしても、割合の合計は 1 のまま", () => {
    let root: LayoutNode = pane(1);
    const sides = ["left", "right", "top", "bottom"] as const;
    for (let id = 2; id < 30; id++) {
      const ids = paneIds(root);
      root = insertPane(root, ids[(id * 7) % ids.length], sides[id % 4], id);
      if (id % 3 === 0) root = removePane(root, ids[(id * 5) % ids.length]) ?? pane(id);
      expect(sizesSumToOne(root)).toBe(true);
    }
  });

  it("端から 1/4 以内に落とすと分割、真ん中ならその区画", () => {
    const rect = { x: 0, y: 0, w: 100, h: 100 };
    expect(zoneAt(rect, 10, 50)).toBe("left");
    expect(zoneAt(rect, 50, 95)).toBe("bottom");
    expect(zoneAt(rect, 50, 50)).toBe("center");
  });
});
