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
  regex: boolean,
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
    const replaced = current.replace(new RegExp(pattern.source, pattern.flags), (...args: unknown[]) => {
      const match = String(args[0]);
      if (match.length === 0) return match;
      count++;
      return regex ? expand(replacement, args) : replacement;
    });
    lines[i] = replaced + ending;
  }
  return count === 0 ? { kind: "none" } : { kind: "ok", text: lines.join(""), count };
}

/**
 * 置き換える文字の `$$`・`$&`・`$1`〜`$99`・`$<名前>` を、一致したものとその組で展開する（String.prototype.replace と同じ
 * 規則。前後を見る正規表現でも正しく展開できるよう、replace のコールバックが受け取った値から作る）。args は
 * コールバックの引数（一致・組…・位置・全体・名前付きの組）
 */
function expand(replacement: string, args: unknown[]): string {
  const named = typeof args[args.length - 1] === "object" ? (args[args.length - 1] as Record<string, string>) : null;
  const groupsEnd = args.length - (named ? 3 : 2);
  const groups = args.slice(1, groupsEnd).map((g) => (g === undefined ? "" : String(g)));
  return replacement.replace(/\$(\$|&|<([^>]*)>|(\d{1,2}))/g, (all, _token, name, digits) => {
    if (all === "$$") return "$";
    if (all === "$&") return String(args[0]);
    if (name !== undefined) return named ? (named[name] ?? "") : all;
    const n = Number(digits);
    if (n >= 1 && n <= groups.length) return groups[n - 1];
    // 2 桁で組がなければ 1 桁として読む（$10 で組が 1 つなら $1 と 0）
    const one = Number(digits[0]);
    if (digits.length === 2 && one >= 1 && one <= groups.length) return groups[one - 1] + digits[1];
    return all;
  });
}
