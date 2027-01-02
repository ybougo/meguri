import { describe, expect, it } from "vitest";
import {
  eregToJs,
  highlightPattern,
  isSearchable,
  isTerminalWholeWord,
  matchRanges,
  previewSegments,
  terminalFindTerm,
} from "$lib/domain/search";
import type { SearchQuery } from "$lib/ipc/bindings/SearchQuery";

const query = (text: string, opts: Partial<SearchQuery> = {}): SearchQuery => ({
  text,
  case_sensitive: false,
  whole_word: false,
  regex: false,
  ...opts,
});

describe("全文検索", () => {
  it("送れる文字は 1 行だけ", () => {
    expect(isSearchable("foo bar")).toBe(true);
    expect(isSearchable("")).toBe(false);
    expect(isSearchable("a\nb")).toBe(false);
    expect(isSearchable("a\u2028b")).toBe(false);
  });

  it("一致した所を探す", () => {
    const ranges = (text: string, q: SearchQuery) => matchRanges(text, highlightPattern(q));
    // 文字どおり（正規表現の記号もそのまま）。大文字と小文字を区別しない
    expect(ranges("a.b axb A.B", query("a.b"))).toEqual([
      [0, 3],
      [8, 11],
    ]);
    expect(ranges("Foo foo", query("foo", { case_sensitive: true }))).toEqual([[4, 7]]);
    // 単語単位（日本語の文字も単語の文字）
    expect(ranges("foo foobar _foo 日本foo foo", query("foo", { whole_word: true }))).toEqual([
      [0, 3],
      [22, 25],
    ]);
    // 正規表現
    expect(ranges("id=12, id=345", query("id=[0-9]+", { regex: true }))).toEqual([
      [0, 5],
      [7, 13],
    ]);
    // POSIX の文字クラスと単語の境目（git grep で使える書き方）も印を付ける
    expect(ranges("id 17, x2", query("[[:digit:]]+", { regex: true }))).toEqual([
      [3, 5],
      [8, 9],
    ]);
    expect(ranges("あい x", query("[[:alpha:]]+", { regex: true }))).toEqual([
      [0, 2],
      [3, 4],
    ]);
    expect(ranges("cat concat", query("\\<cat\\>", { regex: true }))).toEqual([[0, 3]]);
    expect(ranges("日本語 日本 x日本", query("\\<日本\\>", { regex: true }))).toEqual([[4, 6]]);
    expect(eregToJs("[^[:space:]]\\.[[:xdigit:]]")).toBe("[^\\s]\\.[0-9A-Fa-f]");
    expect(ranges("1d:", query("[:digit:]", { regex: true }))).toEqual([
      [1, 2],
      [2, 3],
    ]);
    expect(ranges("]a7", query("[][:digit:]]", { regex: true }))).toEqual([
      [0, 1],
      [2, 3],
    ]);
    // JavaScript で作れない正規表現は印を付けない
    expect(highlightPattern(query("(", { regex: true }))).toBeNull();
    expect(ranges("((", query("(", { regex: true }))).toEqual([]);
    // 空の一致は除く
    expect(ranges("abc", query("x*", { regex: true }))).toEqual([]);
  });

  it("結果の行を区切る", () => {
    expect(previewSegments("    const foo = 1;", [[10, 13]])).toEqual([
      { text: "const ", match: false },
      { text: "foo", match: true },
      { text: " = 1;", match: false },
    ]);
    // 一致した所が遠いときは前を省く
    const long = `${"x".repeat(100)}hit end`;
    expect(previewSegments(long, [[100, 103]], 4)).toEqual([
      { text: "…", match: false },
      { text: "xxxx", match: false },
      { text: "hit", match: true },
      { text: " end", match: false },
    ]);
    // 一致がなければ行頭の空白を落とすだけ
    expect(previewSegments("  abc", [])).toEqual([{ text: "abc", match: false }]);
  });

  it("ターミナルの単語単位の検索は、行の後ろの候補も見つける", () => {
    // SearchAddon と同じく u フラグなしで作り、大文字と小文字を区別しないときは i を付ける
    const find = (line: string, text: string, regex = false) => {
      const t = terminalFindTerm(text, true, regex);
      expect(t.regex).toBe(true);
      return [...line.matchAll(new RegExp(t.term, "gi"))].map((m) => m.index);
    };
    expect(find("foobar foo", "foo")).toEqual([7]);
    expect(find("foo-bar (foo) _foo a.foo", "foo")).toEqual([0, 9, 21]);
    expect(find("a.b axb a.b", "a.b")).toEqual([0, 8]);
    expect(find("id1 xid2 id3", "id[0-9]", true)).toEqual([0, 9]);
    expect(find("x\\foo] [foo", "foo")).toEqual([2, 8]);
    // 単語単位でなければそのまま渡す
    expect(terminalFindTerm("a.b", false, false)).toEqual({ term: "a.b", regex: false, wholeWord: false });
  });

  it("ターミナルの単語単位の検索で、次へ進んでも単語の途中を選ばない", () => {
    // SearchAddon の「次へ」をなぞる: 前の一致の後ろだけを正規表現に渡し、見つけたものを行全体で確かめる
    const findFrom = (line: string, text: string, regex: boolean, offset: number) => {
      const t = terminalFindTerm(text, true, regex);
      const re = new RegExp(t.term, "gi");
      const m = re.exec(line.slice(offset));
      if (!m || m[0].length === 0) return undefined;
      const index = offset + m.index;
      if (t.wholeWord && !isTerminalWholeWord(line, index, m[0].length)) return undefined;
      return [index, m[0].length];
    };
    // 前の一致（great）の後ろから探すと、切れ目を行頭とみなして -bar に一致するが、行全体では単語の途中なので選ばない
    expect(findFrom("great-bar", "great|[-]bar", true, 0)).toEqual([0, 5]);
    expect(findFrom("great-bar", "great|[-]bar", true, 5)).toBeUndefined();
    // 切れ目の後ろの区切りで始まる候補を飛ばし、同じ行の後ろの正しい一致に進む
    expect(findFrom("some-word some", "some|[-]word", true, 0)).toEqual([0, 4]);
    expect(findFrom("some-word some", "some|[-]word", true, 4)).toEqual([10, 4]);
    // 前を探すとき（前の一致の手前までを渡す）も、切れ目の前の区切りで終わる候補を選ばない
    // （`x-y` の `y` の前を探すと `x-` が渡る。`x-` は行全体では y が続くので単語でない）
    const back = terminalFindTerm("x-|y", true, true);
    expect([..."x-".matchAll(new RegExp(back.term, "gi"))]).toEqual([]);
    // 行の最初の候補が単語でなくても、後ろの候補を見つける
    expect(findFrom("foobar foo", "foo", false, 0)).toEqual([7, 3]);
    expect(isTerminalWholeWord("a foo", 2, 3)).toBe(true);
    expect(isTerminalWholeWord("xfoo", 1, 3)).toBe(false);
  });
});
