import type { SearchHit } from "$lib/ipc/bindings/SearchHit";

/** 置き換えられない理由になる検索の設定（case は大文字と小文字を区別していない、word は単語単位、regex は正規表現） */
export type ReplaceBlocker = "case" | "word" | "regex";

/** 置き換えられるようにするために変える検索の設定（置き換えられれば空） */
export function replaceBlockers(query: {
  regex: boolean;
  whole_word: boolean;
  case_sensitive: boolean;
}): ReplaceBlocker[] {
  return [
    ...(query.case_sensitive ? [] : (["case"] as const)),
    ...(query.whole_word ? (["word"] as const) : []),
    ...(query.regex ? (["regex"] as const) : []),
  ];
}

/**
 * 置き換えに使う正規表現。検索（git grep・grep の文字どおりの検索）と同じ所に一致すると言えるものだけを作る: 大文字と
 * 小文字を区別する、文字どおりの、単語単位でない検索。それ以外は、一致する範囲が検索と違うことがある（大文字と小文字を
 * 区別しない grep は、ſ を s と、K（Kelvin の記号）を k と同じに見るなど）ので作らない（null）
 */
export function replacePattern(query: {
  text: string;
  regex: boolean;
  whole_word: boolean;
  case_sensitive: boolean;
}): RegExp | null {
  if (!query.text || replaceBlockers(query).length > 0) return null;
  return new RegExp(query.text.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&"), "g");
}

/** 1 つのファイルを置き換えた結果 */
export type ReplaceOutcome =
  | { kind: "ok"; text: string; count: number }
  /** 検索した後に書き換えられた（一致した行の中身が、検索したときと違う） */
  | { kind: "changed" }
  /** 長いので検索の結果で行を切っていて、検索したときの中身と比べられない */
  | { kind: "clipped" }
  /** 置き換えるものがない（検索と同じ規則で探しても、一致がなかった） */
  | { kind: "none" };

/**
 * 行の中身と行の終わり。検索の結果と同じく、改行（\n）と、その前の CR を 1 つだけ除く（CR が増えていたら、検索の
 * 結果と違うものとして見分けるように）
 */
function splitLine(line: string): { body: string; ending: string } {
  const nl = line.endsWith("\n") ? "\n" : "";
  const rest = nl ? line.slice(0, -1) : line;
  const cr = rest.endsWith("\r") ? "\r" : "";
  return { body: cr ? rest.slice(0, -1) : rest, ending: cr + nl };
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
    const { body: current, ending } = splitLine(line);
    if (current !== hit.text) return { kind: "changed" };
    if (only !== undefined && hit.line !== only) continue;
    const replaced = current.replace(new RegExp(pattern.source, pattern.flags), (match: string) => {
      if (match.length === 0) return match;
      count++;
      return replacement;
    });
    lines[i] = replaced + ending;
  }
  return count === 0 ? { kind: "none" } : { kind: "ok", text: lines.join(""), count };
}
