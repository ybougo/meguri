import type { SearchHit } from "$lib/ipc/bindings/SearchHit";

/** 1 つのファイルを置き換えた結果 */
export type ReplaceOutcome =
  | { kind: "ok"; text: string; count: number }
  /** 検索した後に書き換えられた（一致した行の中身が、検索したときと違う） */
  | { kind: "changed" }
  /** 長いので検索の結果で行を切っていて、検索したときの中身と比べられない */
  | { kind: "clipped" }
  /** 置き換えるものがない（検索と同じ規則で探しても、一致がなかった） */
  | { kind: "none" };

/** 行の終わりの改行（\n か \r\n）を除いた中身 */
function body(line: string): string {
  return line.replace(/\r?\n$/, "");
}

/**
 * 全文検索で一致した行（hits）だけを置き換える（only があれば、その行だけ）。行の中身が検索したときと違えば（エージェント
 * などが書き換えた）、何も置き換えない。確かめるのは only によらず、そのファイルの一致したすべての行（ファイルごとに、
 * 検索した後に書き換えられていないことを確かめるため）。pattern は検索と同じ規則の正規表現（g 付き）。regex なら replacement の `$1` などを使え、でなければ
 * 文字どおりに入れる。空の一致は置き換えない
 */
export function replaceInText(
  text: string,
  hits: readonly SearchHit[],
  pattern: RegExp,
  replacement: string,
  only?: number,
): ReplaceOutcome {
  if (hits.some((h) => h.clipped)) return { kind: "clipped" };
  const lines = text.split(/(?<=\n)/);
  let count = 0;
  for (const hit of hits) {
    const i = hit.line - 1;
    const line = lines[i];
    if (line === undefined) return { kind: "changed" };
    const current = body(line);
    if (current !== hit.text && current.replace(/\r$/, "") !== hit.text.replace(/\r$/, "")) {
      return { kind: "changed" };
    }
    if (only !== undefined && hit.line !== only) continue;
    const ending = line.slice(current.length);
    const replaced = current.replace(new RegExp(pattern.source, pattern.flags), (match: string) => {
      if (match.length === 0) return match;
      count++;
      return replacement;
    });
    lines[i] = replaced + ending;
  }
  return count === 0 ? { kind: "none" } : { kind: "ok", text: lines.join(""), count };
}
