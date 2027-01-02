/**
 * 差分の取り方。@codemirror/merge の既定は文書全体を文字単位で比べ、変更が多いと途中から
 * 「残り全部が 1 つの変更」という粗い結果に切り替わる（lock ファイルの版の更新などで、ほとんどの行が変わったように見える）。
 * git の patience diff と同じく、先に行単位で比べ（両方に 1 回ずつしか出ない行を目印に区切り、区切った中を比べる）、
 * 変わった行の塊の中だけを文字単位で比べる。
 * 行の比べ方を Myers だけにすると、変わった行が多いファイルで時間が変更の数に比例して延び、打ち切ると結果が崩れるため。
 * 時間の上限（BUDGET_MS）を超えた所は、行の塊のまま出す
 */

import { Change, diff } from "@codemirror/merge";
import type { DiffConfig } from "@codemirror/merge";

/** 1 回の差分にかける時間の上限（ミリ秒）。超えたら、残りは行の塊のまま（文字単位では比べない）にする */
const BUDGET_MS = 500;
/** 塊の中を文字単位で比べるときの上限 */
const INNER_TIMEOUT_MS = 200;
const INNER_SCAN_LIMIT = 500;
/**
 * 文字単位で比べる塊の大きさの上限（片側の文字数）。@codemirror/merge の diff は、同じ文字が続くと共通部分の探索が
 * 長さの 2 乗になり、時間の上限も効かない。これより大きい塊は、どのみち粗い比べ方に切り替わる大きさでもある
 */
const INNER_MAX_CHARS = 4000;

/** 行の範囲 [aFrom, aTo) と [bFrom, bTo) */
type Block = [number, number, number, number];

/** 改行も含めて行に分ける（最後の行は改行がないこともある） */
function splitLines(text: string): string[] {
  const lines = text.split(/(?<=\n)/);
  return lines.length === 1 && lines[0] === "" ? [] : lines;
}

/** 行の位置（文字の位置）。最後に全体の長さを足す */
function lineStarts(lines: string[]): number[] {
  const starts = [0];
  for (const line of lines) starts.push(starts[starts.length - 1] + line.length);
  return starts;
}

/** 同じ中身の行に同じ番号を当てる */
function lineIds(a: string[], b: string[]): [Int32Array, Int32Array] {
  const ids = new Map<string, number>();
  const encode = (lines: string[]) =>
    Int32Array.from(lines, (line) => {
      let id = ids.get(line);
      if (id === undefined) {
        id = ids.size;
        ids.set(line, id);
      }
      return id;
    });
  return [encode(a), encode(b)];
}

/**
 * 範囲の中で両方に 1 回ずつしか出ない行の組のうち、順番が両方で同じになる最も長い並び（patience diff の目印）
 */
function anchorsOf(a: Int32Array, b: Int32Array, [aFrom, aTo, bFrom, bTo]: Block): [number, number][] {
  const inA = new Map<number, number>();
  for (let i = aFrom; i < aTo; i++) inA.set(a[i], inA.has(a[i]) ? -1 : i);
  const inB = new Map<number, number>();
  for (let j = bFrom; j < bTo; j++) inB.set(b[j], inB.has(b[j]) ? -1 : j);
  const pairs: [number, number][] = [];
  for (let j = bFrom; j < bTo; j++) {
    const i = inA.get(b[j]);
    if (i !== undefined && i >= 0 && inB.get(b[j]) === j) pairs.push([i, j]);
  }
  // A の位置が増えていく最も長い並び（B の位置の順に並んでいる）
  const tails: number[] = [];
  const prev = new Int32Array(pairs.length).fill(-1);
  for (let k = 0; k < pairs.length; k++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]][0] < pairs[k][0]) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[k] = tails[lo - 1];
    tails[lo] = k;
  }
  const out: [number, number][] = [];
  for (let k = tails.length ? tails[tails.length - 1] : -1; k >= 0; k = prev[k]) out.push(pairs[k]);
  return out.reverse();
}

/**
 * 目印のない範囲を Myers の線形空間の方法で、真ん中の共通部分（middle snake）の前後に分ける。
 * 分けた 2 つは呼び出し元がまた比べる（その中に目印が見つかれば、そこで区切る）。
 * @codemirror/merge の diff に任せると、同じ行が続く文書で共通部分の探索が長さの 2 乗になり、時間の上限も効かないため自前で持つ。
 * 途中の状態は範囲の長さに比例する分しか持たないので、編集の数に上限を設けなくてよい。
 * 共通の行がない・時間の上限を超えたときは null（範囲全体を 1 つの塊にする）
 */
function splitAtMiddle(a: Int32Array, b: Int32Array, box: Block, deadline: number): [Block, Block] | null {
  const [left, right, top, bottom] = box;
  const inA = new Set(a.subarray(left, right));
  if (!b.subarray(top, bottom).some((id) => inA.has(id))) return null;
  const delta = right - left - (bottom - top);
  const odd = (delta & 1) !== 0;
  const max = Math.ceil((right - left + bottom - top) / 2);
  const offset = max + 1;
  /** forward[k]: 前から編集 d 回で対角線 k（(x - left) - (y - top)）の上で届いた x */
  const forward = new Int32Array(2 * max + 3);
  /** backward[c]: 後ろから編集 d 回で対角線 c（k - delta）の上で届いた y */
  const backward = new Int32Array(2 * max + 3);
  forward[offset + 1] = left;
  backward[offset + 1] = bottom;
  const split = (x0: number, y0: number, x1: number, y1: number): [Block, Block] | null => {
    const head: Block = [left, x0, top, y0];
    const tail: Block = [x1, right, y1, bottom];
    const same = (p: Block) => p[0] === left && p[1] === right && p[2] === top && p[3] === bottom;
    return same(head) || same(tail) ? null : [head, tail];
  };
  for (let d = 0; d <= max; d++) {
    if (d % 16 === 0 && Date.now() > deadline) return null;
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && forward[offset + k - 1] < forward[offset + k + 1])
          ? forward[offset + k + 1]
          : forward[offset + k - 1] + 1;
      let y = top + (x - left) - k;
      const x0 = x;
      const y0 = y;
      while (x < right && y < bottom && a[x] === b[y]) {
        x++;
        y++;
      }
      forward[offset + k] = x;
      const c = k - delta;
      if (odd && c >= -(d - 1) && c <= d - 1 && y >= backward[offset + c]) return split(x0, y0, x, y);
    }
    for (let c = -d; c <= d; c += 2) {
      let y =
        c === -d || (c !== d && backward[offset + c - 1] > backward[offset + c + 1])
          ? backward[offset + c + 1]
          : backward[offset + c - 1] - 1;
      const k = c + delta;
      let x = left + k + (y - top);
      const x1 = x;
      const y1 = y;
      while (x > left && y > top && a[x - 1] === b[y - 1]) {
        x--;
        y--;
      }
      backward[offset + c] = y;
      if (!odd && k >= -d && k <= d && x <= forward[offset + k]) return split(x, y, x1, y1);
    }
  }
  return null;
}

/** 行単位の変更（行の範囲）。A の位置の順に並べ、隣り合うものはつなぐ */
function lineBlocks(a: Int32Array, b: Int32Array, deadline: number): Block[] {
  const out: Block[] = [];
  const todo: Block[] = [[0, a.length, 0, b.length]];
  for (let block = todo.pop(); block; block = todo.pop()) {
    let [aFrom, aTo, bFrom, bTo] = block;
    while (aFrom < aTo && bFrom < bTo && a[aFrom] === b[bFrom]) {
      aFrom++;
      bFrom++;
    }
    while (aFrom < aTo && bFrom < bTo && a[aTo - 1] === b[bTo - 1]) {
      aTo--;
      bTo--;
    }
    const rest: Block = [aFrom, aTo, bFrom, bTo];
    if (aFrom === aTo || bFrom === bTo) {
      if (aFrom < aTo || bFrom < bTo) out.push(rest);
      continue;
    }
    // 目印が 1 つずつしか見つからない文書では、目印を探すだけで長さの 2 乗の時間がかかるので、ここでも時間を見る
    if (Date.now() > deadline) {
      out.push(rest);
      continue;
    }
    const anchors = anchorsOf(a, b, rest);
    if (anchors.length === 0) {
      const halves = splitAtMiddle(a, b, rest, deadline);
      if (halves) todo.push(...halves);
      else out.push(rest);
      continue;
    }
    let pa = aFrom;
    let pb = bFrom;
    for (const [i, j] of anchors) {
      todo.push([pa, i, pb, j]);
      pa = i + 1;
      pb = j + 1;
    }
    todo.push([pa, aTo, pb, bTo]);
  }
  out.sort((x, y) => x[0] - y[0] || x[2] - y[2]);
  return joinAdjacent(slideDown(a, b, joinAdjacent(out)));
}

/** 行を足しただけ・消しただけの塊を、同じ中身の行が続く限り下へずらす（git と同じ。空行の並びに足した空行は、並びの最後に出す） */
function slideDown(a: Int32Array, b: Int32Array, blocks: Block[]): Block[] {
  return blocks.map(([aFrom, aTo, bFrom, bTo], k) => {
    const next = blocks[k + 1];
    const nextA = next ? next[0] : a.length;
    const nextB = next ? next[2] : b.length;
    if (aFrom === aTo) {
      while (aTo < nextA && bTo < nextB && b[bFrom] === b[bTo]) {
        aFrom++;
        aTo++;
        bFrom++;
        bTo++;
      }
    } else if (bFrom === bTo) {
      while (aTo < nextA && bTo < nextB && a[aFrom] === a[aTo]) {
        aFrom++;
        aTo++;
        bFrom++;
        bTo++;
      }
    }
    return [aFrom, aTo, bFrom, bTo];
  });
}

function joinAdjacent(blocks: Block[]): Block[] {
  const merged: Block[] = [];
  for (const block of blocks) {
    const last = merged[merged.length - 1];
    if (last && last[1] === block[0] && last[3] === block[2]) {
      last[1] = block[1];
      last[3] = block[3];
    } else {
      merged.push([...block]);
    }
  }
  return merged;
}

/** 行単位の変更（行の範囲。0 から、終わりは次の行）: `[A の始まり, A の終わり, B の始まり, B の終わり]` */
export function changedLines(a: string, b: string): readonly Block[] {
  const [idsA, idsB] = lineIds(splitLines(a), splitLines(b));
  return lineBlocks(idsA, idsB, Date.now() + BUDGET_MS);
}

export function lineDiff(a: string, b: string): readonly Change[] {
  const deadline = Date.now() + BUDGET_MS;
  const linesA = splitLines(a);
  const linesB = splitLines(b);
  const [idsA, idsB] = lineIds(linesA, linesB);
  const startsA = lineStarts(linesA);
  const startsB = lineStarts(linesB);
  const out: Change[] = [];
  for (const [la, ta, lb, tb] of lineBlocks(idsA, idsB, deadline)) {
    const fromA = startsA[la];
    const toA = startsA[ta];
    const fromB = startsB[lb];
    const toB = startsB[tb];
    const remaining = Math.min(INNER_TIMEOUT_MS, deadline - Date.now());
    const large = toA - fromA > INNER_MAX_CHARS || toB - fromB > INNER_MAX_CHARS;
    if (fromA === toA || fromB === toB || remaining < 1 || large) {
      out.push(new Change(fromA, toA, fromB, toB));
      continue;
    }
    const inner = diff(a.slice(fromA, toA), b.slice(fromB, toB), { scanLimit: INNER_SCAN_LIMIT, timeout: remaining });
    for (const d of inner) out.push(new Change(fromA + d.fromA, fromA + d.toA, fromB + d.fromB, fromB + d.toB));
  }
  return out;
}

/** MergeView・unifiedMergeView・Chunk に渡す設定 */
export const lineDiffConfig: DiffConfig = { override: lineDiff };
