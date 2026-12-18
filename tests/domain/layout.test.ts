import { describe, expect, it } from "vitest";
import {
  appendRight,
  equalizeAll,
  insertPane,
  movePane,
  paneRects,
  paneIds,
  removePane,
  splitPlace,
  swapPanes,
  zoneAt,
  type LayoutNode,
} from "$lib/domain/layout";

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

  it("区画を足す場所は、区画の長いほうの辺で分け、狭すぎればいちばん大きい区画を分ける", () => {
    const sizes: Record<number, { w: number; h: number }> = {
      1: { w: 900, h: 400 },
      2: { w: 300, h: 700 },
      3: { w: 250, h: 200 },
      4: { w: 1000, h: 800 },
    };
    const at = (id: number) => sizes[id] ?? null;
    expect(splitPlace(1, [1, 2], at)).toEqual({ paneId: 1, side: "right" });
    expect(splitPlace(2, [1, 2], at)).toEqual({ paneId: 2, side: "bottom" });
    // 3 は分けると 160 px を切るので、いちばん大きい 4 を分ける
    expect(splitPlace(3, [1, 2, 3, 4], at)).toEqual({ paneId: 4, side: "right" });
    // 境目の幅を除くと 160 px を切るなら、分けない
    sizes[5] = { w: 324, h: 100 };
    expect(splitPlace(5, [4, 5], at)).toEqual({ paneId: 4, side: "right" });
    expect(splitPlace(9, [1], at)).toEqual({ paneId: 9, side: "bottom" });
  });

  it("大きさをそろえる・区画を入れ替える・区画を動かす", () => {
    const root: LayoutNode = {
      kind: "split",
      dir: "row",
      sizes: [0.7, 0.3],
      children: [pane(1), { kind: "split", dir: "column", sizes: [0.2, 0.8], children: [pane(2), pane(3)] }],
    };
    const even = equalizeAll(root);
    expect(even.kind === "split" && even.sizes).toEqual([0.5, 0.5]);
    expect(even.kind === "split" && even.children[1].kind === "split" && even.children[1].sizes).toEqual([0.5, 0.5]);
    expect(paneIds(swapPanes(root, 1, 3))).toEqual([3, 2, 1]);
    const moved = movePane(root, 1, 3, "bottom");
    expect(paneIds(moved)).toEqual([2, 3, 1]);
    expect(sizesSumToOne(moved)).toBe(true);
    expect(movePane(root, 2, 2, "left")).toBe(root);
  });

  it("並びと右側全体の大きさから、区画の位置と大きさを求める（境目の幅を引く）", () => {
    const root: LayoutNode = {
      kind: "split",
      dir: "row",
      sizes: [0.5, 0.5],
      children: [pane(1), { kind: "split", dir: "column", sizes: [0.25, 0.75], children: [pane(2), pane(3)] }],
    };
    const rects = paneRects(root, { x: 0, y: 0, w: 1006, h: 406 });
    expect(rects.get(1)).toEqual({ x: 0, y: 0, w: 500, h: 406 });
    expect(rects.get(2)).toEqual({ x: 506, y: 0, w: 500, h: 100 });
    expect(rects.get(3)).toEqual({ x: 506, y: 106, w: 500, h: 300 });
  });
});
