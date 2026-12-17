/**
 * 区画の並び（VS Code のエディタグループと同じ考え方）。葉が区画、節が横（row）か縦（column）の分割。
 * sizes は子の大きさの割合（合計 1）。
 */

export type Side = "left" | "right" | "top" | "bottom";
/** 区画に落としたときの位置。端なら分割、center ならその区画に出す */
export type Zone = Side | "center";

export type LayoutNode = { kind: "pane"; id: number } | SplitNode;

export interface SplitNode {
  kind: "split";
  dir: "row" | "column";
  children: LayoutNode[];
  sizes: number[];
}

/** 左上から順の区画の ID */
export function paneIds(node: LayoutNode | null): number[] {
  if (!node) return [];
  return node.kind === "pane" ? [node.id] : node.children.flatMap(paneIds);
}

/**
 * 並びの右端に新しい区画を足した並びを返す。全体が横の分割なら子として足し、ほかの区画を同じ割合で縮める。
 * そうでなければ、全体と新しい区画を横に半分ずつ並べる
 */
export function appendRight(root: LayoutNode, id: number): LayoutNode {
  return appendNodeRight(root, { kind: "pane", id });
}

/** 並び全体の右端に、区画の並び（分割の向きと比率を含む）をそのまま足す */
export function appendNodeRight(root: LayoutNode, node: LayoutNode): LayoutNode {
  if (root.kind === "split" && root.dir === "row") {
    const n = root.children.length;
    return {
      ...root,
      children: [...root.children, node],
      sizes: [...root.sizes.map((s) => (s * n) / (n + 1)), 1 / (n + 1)],
    };
  }
  return { kind: "split", dir: "row", children: [root, node], sizes: [0.5, 0.5] };
}

/** target の区画の side 側に新しい区画を入れた並びを返す */
export function insertPane(root: LayoutNode, target: number, side: Side, id: number): LayoutNode {
  const dir = side === "left" || side === "right" ? "row" : "column";
  const before = side === "left" || side === "top";
  const leaf: LayoutNode = { kind: "pane", id };

  function visit(node: LayoutNode): LayoutNode {
    if (node.kind === "pane") {
      if (node.id !== target) return node;
      return { kind: "split", dir, children: before ? [leaf, node] : [node, leaf], sizes: [0.5, 0.5] };
    }
    const i = node.children.findIndex((c) => c.kind === "pane" && c.id === target);
    if (i >= 0 && node.dir === dir) {
      // 同じ向きの分割の中なら、兄弟として入れて target の大きさを半分ずつにする
      const children = [...node.children];
      const sizes = [...node.sizes];
      const half = sizes[i] / 2;
      sizes[i] = half;
      const at = before ? i : i + 1;
      children.splice(at, 0, leaf);
      sizes.splice(at, 0, half);
      return { ...node, children, sizes };
    }
    return { ...node, children: node.children.map(visit) };
  }
  return visit(root);
}

/** 区画を取り除いた並びを返す。区画がなくなれば null */
export function removePane(root: LayoutNode, id: number): LayoutNode | null {
  function visit(node: LayoutNode): LayoutNode | null {
    if (node.kind === "pane") return node.id === id ? null : node;
    const children: LayoutNode[] = [];
    const sizes: number[] = [];
    node.children.forEach((c, i) => {
      const v = visit(c);
      if (v) {
        children.push(v);
        sizes.push(node.sizes[i]);
      }
    });
    if (children.length === 0) return null;
    if (children.length === 1) return children[0];
    const total = sizes.reduce((a, b) => a + b, 0);
    // 子が同じ向きの分割になったら平らにする
    const flatChildren: LayoutNode[] = [];
    const flatSizes: number[] = [];
    children.forEach((c, i) => {
      const share = sizes[i] / total;
      if (c.kind === "split" && c.dir === node.dir) {
        c.children.forEach((cc, j) => {
          flatChildren.push(cc);
          flatSizes.push(share * c.sizes[j]);
        });
      } else {
        flatChildren.push(c);
        flatSizes.push(share);
      }
    });
    return { ...node, children: flatChildren, sizes: flatSizes };
  }
  return visit(root);
}

/** 区画の上の位置から、落とす位置を決める（端から 1/4 以内なら分割） */
export function zoneAt(rect: { x: number; y: number; w: number; h: number }, px: number, py: number): Zone {
  const rx = (px - rect.x) / rect.w;
  const ry = (py - rect.y) / rect.h;
  const dist: [Side, number][] = [
    ["left", rx],
    ["right", 1 - rx],
    ["top", ry],
    ["bottom", 1 - ry],
  ];
  const [side, d] = dist.reduce((a, b) => (b[1] < a[1] ? b : a));
  return d < 0.25 ? side : "center";
}

/** 保存用の形。区画はリポジトリの添字と worktree のパスで表す */
export type SavedNode = { pane: SavedPane } | { dir: "row" | "column"; sizes: number[]; children: SavedNode[] };

/** 保存する区画の中身 */
export interface SavedPane {
  /** リポジトリの添字 */
  repo: number;
  /** worktree のパス */
  path: string;
  /** ターミナルの数（シェルは引き継げないので、この数だけ開き直す）。古い設定にはない */
  terms?: number;
  /** 開いていたファイル・差分のタブ */
  docs?: SavedDoc[];
  /** 表に出していたファイル・差分のタブ（docs の添字）。null ならターミナル */
  activeDoc?: number | null;
}

export type SavedDoc =
  | {
      kind: "file";
      path: string;
      /** 区画と別のリポジトリのファイル（全文検索でほかのリポジトリのものを開いた）なら、そのリポジトリ（repos の添字） */
      repo?: number;
    }
  | {
      kind: "diff";
      /** 区画と別のリポジトリの差分（ほかのリポジトリのファイルのタブが差分に替わった）なら、そのリポジトリ */
      repo?: number;
      worktree: string;
      path: string;
      orig: string | null;
      status: string;
      /** 比べる相手（なければ HEAD） */
      base?: { rev: string; label: string } | null;
    };

export interface SavedLayout {
  root: SavedNode;
  /** フォーカスしていた区画（左上から何番目か） */
  focused: number;
}
