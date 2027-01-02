import { changedLines } from "$lib/editor/lineDiff";

/**
 * 選んだ行（side の側の from〜to 行目。1 から）の差分を、行の頭に `-`・`+`・空白を付けて書く。選んだ行の塊の、反対の側の
 * 行も入れる（変えた行だけを選んでも、何から変わったかが分かるように）
 */
export function diffExcerpt(head: string, work: string, side: "head" | "work", from: number, to: number): string {
  const before = head.split("\n");
  const after = work.split("\n");
  const own = side === "head" ? before : after;
  const [start, end] = [from - 1, Math.min(to, own.length)];
  const out: string[] = [];
  let at = start;
  for (const [aFrom, aTo, bFrom, bTo] of changedLines(head, work)) {
    const [ownFrom, ownTo] = side === "head" ? [aFrom, aTo] : [bFrom, bTo];
    // 選んだ側に行がない塊（消しただけ・足しただけ）は、その場所が選んだ範囲の中にあれば入れる
    const touches = ownFrom === ownTo ? ownFrom >= start && ownFrom < end : ownFrom < end && ownTo > start;
    if (!touches) continue;
    for (; at < ownFrom; at++) out.push(` ${own[at]}`);
    const [first, last] = [Math.max(ownFrom, start), Math.min(ownTo, end)];
    const [removed, added] =
      side === "head"
        ? [before.slice(first, last), after.slice(bFrom, bTo)]
        : [before.slice(aFrom, aTo), after.slice(first, last)];
    out.push(...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`));
    at = Math.max(at, last);
  }
  for (; at < end; at++) out.push(` ${own[at]}`);
  return out.join("\n");
}
