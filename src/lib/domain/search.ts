import type { SearchQuery } from "$lib/ipc/bindings/SearchQuery";

/** 探す文字として送れるか（1 文字以上の 1 行。制御文字と行・段落の区切りは含めない） */
export function isSearchable(text: string): boolean {
  return text.length > 0 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text);
}

/** 単語の文字（git grep -w と同じく、英数字と _。日本語などの文字も含める） */
const WORD = String.raw`[\p{L}\p{N}_]`;

/**
 * 結果の行で一致した所に印を付けるための正規表現。git grep と同じ条件で作る。正規表現は git grep（POSIX の拡張正規表現）と
 * JavaScript で書き方の違うものがあるので、作れなければ null（印を付けないだけで、結果は git grep のもの）
 */
export function highlightPattern(query: SearchQuery): RegExp | null {
  const source = query.regex ? eregToJs(query.text) : escapeRegExp(query.text);
  const body = query.whole_word ? `(?<!${WORD})(?:${source})(?!${WORD})` : source;
  try {
    return new RegExp(body, query.case_sensitive ? "gu" : "giu");
  } catch {
    return null;
  }
}

/**
 * POSIX の文字クラス（`[:digit:]` など）を、JavaScript の正規表現（u フラグ付き）の書き方にしたもの。git grep（UTF-8 の
 * ロケール）と同じく、文字・数字の分類は Unicode で見る（digit と xdigit は ASCII だけ）
 */
const POSIX_CLASSES: Record<string, string> = {
  alpha: String.raw`\p{L}`,
  digit: "0-9",
  alnum: String.raw`\p{L}\p{N}`,
  upper: String.raw`\p{Lu}`,
  lower: String.raw`\p{Ll}`,
  space: String.raw`\s`,
  blank: String.raw` \t`,
  punct: String.raw`\p{P}\p{S}`,
  xdigit: "0-9A-Fa-f",
  cntrl: String.raw`\p{Cc}`,
  print: String.raw`\P{Cc}`,
  graph: String.raw`\p{L}\p{M}\p{N}\p{P}\p{S}`,
};

/**
 * git grep の正規表現（POSIX の拡張正規表現と GNU の拡張）を、JavaScript の正規表現の書き方にする（開いたファイル・
 * 結果の一覧で一致した所に印を付けるため）。文字クラス（`[[:digit:]]`）と単語の境目（`\<`・`\>`）を書き換える。
 * ほかの書き方はそのまま（JavaScript で作れなければ、印を付けないだけ）
 */
export function eregToJs(source: string): string {
  let out = "";
  let bracketStart = -1;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "\\") {
      const next = source[i + 1] ?? "";
      if (bracketStart < 0 && next === "<") out += `(?<!${WORD})(?=${WORD})`;
      else if (bracketStart < 0 && next === ">") out += `(?<=${WORD})(?!${WORD})`;
      else out += c + next;
      i++;
      continue;
    }
    if (bracketStart >= 0) {
      const m = c === "[" ? /^\[:(\w+):\]/.exec(source.slice(i)) : null;
      if (m && Object.hasOwn(POSIX_CLASSES, m[1])) {
        out += POSIX_CLASSES[m[1]];
        i += m[0].length - 1;
        continue;
      }
      if (c === "]") {
        if (i === bracketStart) {
          out += String.raw`\]`;
          continue;
        }
        bracketStart = -1;
      }
    } else if (c === "[") {
      bracketStart = i + (source[i + 1] === "^" ? 2 : 1);
    }
    out += c;
  }
  return out;
}

/** 正規表現の中で、文字どおりに一致させる */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/** xterm.js の SearchAddon が単語の区切りとみなす文字（SearchEngine の NON_WORD_CHARACTERS と同じ） */
const TERMINAL_NON_WORD = " ~!@#$%^&*()+`-=[]{}|\\;:\"',./<>?";

/**
 * ターミナルの出力の検索（SearchAddon）に渡す語と条件。
 *
 * 単語単位は、前後が区切りであることを正規表現で書き、SearchAddon の wholeWord も付けて渡す。
 * - wholeWord だけでは、行の中で最初に見つかった候補が単語でないと、その行の後ろの候補を調べない（`foobar foo` で
 *   `foo` が見つからない）。正規表現で単語でない候補を飛ばす
 * - 次を探すとき、SearchAddon は前の一致の後ろだけを正規表現に渡すので、その切れ目を行頭とみなす（前を探すときは、
 *   前の一致の手前までを渡すので行末とみなす）。前の一致の直後は区切りの文字なので、区切りの文字で始まる候補
 *   （`great-bar` で `great|[-]bar` の次の `-bar`）が切れ目で単語に見える。そこで、行頭・行末を区切りとみなすのは、
 *   候補の端が区切りの文字でないときだけにする。行の後ろの候補を飛ばさずに探せる（`some-word some` の `some`）
 * - それでも切れ目で単語に見える候補（ターミナルで自分で選んだ所から探すときなど）は、行全体で前後の文字を確かめる
 *   wholeWord が落とす
 *
 * 行頭の区切りの文字で始まる候補（行頭の `-bar`）は単語として扱わない。SearchAddon は正規表現を u フラグなしで作るので、
 * その書き方にする
 */
export function terminalFindTerm(
  text: string,
  wholeWord: boolean,
  regex: boolean,
): { term: string; regex: boolean; wholeWord: boolean } {
  if (!wholeWord) return { term: text, regex, wholeWord: false };
  const source = regex ? text : escapeRegExp(text);
  const sep = `[${TERMINAL_NON_WORD.replace(/[\\\][^-]/g, "\\$&")}]`;
  const before = `(?:(?<=${sep})|^(?!${sep}))`;
  const after = `(?:(?=${sep})|$(?<!${sep}))`;
  return { term: `${before}(?:${source})${after}`, regex: true, wholeWord: true };
}

/**
 * SearchAddon の wholeWord の確かめ方（行全体で、一致の前後が行の端か区切りか）。テストで SearchAddon の動きをなぞるのに使う
 */
export function isTerminalWholeWord(line: string, index: number, length: number): boolean {
  const before = index === 0 || TERMINAL_NON_WORD.includes(line[index - 1]);
  const after = index + length === line.length || TERMINAL_NON_WORD.includes(line[index + length]);
  return before && after;
}

/** 一致した範囲（[始め, 終わり)）。空の一致は除き、多すぎるときは先頭から limit 個 */
export function matchRanges(text: string, pattern: RegExp | null, limit = 50): [number, number][] {
  if (!pattern) return [];
  const ranges: [number, number][] = [];
  for (const m of text.matchAll(pattern)) {
    if (m[0].length === 0) continue;
    ranges.push([m.index, m.index + m[0].length]);
    if (ranges.length >= limit) break;
  }
  return ranges;
}

/** 結果の行の表示の 1 区切り。match なら一致した所 */
export interface Segment {
  text: string;
  match: boolean;
}

/**
 * 結果の行を、表示する区切りに分ける。行頭の空白は落とし、最初の一致が `before` 文字より後ろにあれば、
 * 前を省いて「…」から始める（長い行で、一致した所が左の一覧の幅に入るように）
 */
export function previewSegments(text: string, ranges: [number, number][], before = 24): Segment[] {
  let start = text.length - text.trimStart().length;
  const first = ranges[0]?.[0];
  let lead = "";
  if (first !== undefined && first - start > before) {
    start = first - before;
    // サロゲートペアの途中から始めない
    if (/[\uDC00-\uDFFF]/.test(text[start] ?? "")) start--;
    lead = "…";
  }
  const segments: Segment[] = lead ? [{ text: lead, match: false }] : [];
  let at = start;
  for (const [s, e] of ranges) {
    if (e <= at) continue;
    const from = Math.max(s, at);
    if (from > at) segments.push({ text: text.slice(at, from), match: false });
    segments.push({ text: text.slice(from, e), match: true });
    at = e;
  }
  if (at < text.length) segments.push({ text: text.slice(at), match: false });
  return segments;
}
