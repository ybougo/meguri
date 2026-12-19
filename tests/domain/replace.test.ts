import { describe, expect, it } from "vitest";
import { replaceInText, replacePattern } from "$lib/domain/replace";

const hit = (line: number, text: string, clipped = false) => ({ line, text, clipped });

describe("全文検索の置換", () => {
  it("一致した行だけを文字どおりに置き換え、ほかの行と改行はそのまま残す", () => {
    const text = "foo bar\r\nfoo\nkeep foo\n";
    const r = replaceInText(text, [hit(1, "foo bar\r"), hit(2, "foo")], /foo/gu, "$1");
    expect(r).toEqual({ kind: "ok", text: "$1 bar\r\n$1\nkeep foo\n", count: 2 });
  });

  it("only があれば、すべての一致した行を確かめてから、その行だけを置き換える", () => {
    const text = "foo 1\nfoo 2\n";
    expect(replaceInText(text, [hit(1, "foo 1"), hit(2, "foo 2")], /foo/gu, "x", 2)).toEqual({
      kind: "ok",
      text: "foo 1\nx 2\n",
      count: 1,
    });
    expect(replaceInText(text, [hit(1, "foo one"), hit(2, "foo 2")], /foo/gu, "x", 2)).toEqual({ kind: "changed" });
  });

  it("検索した後に書き換えられた・行を切っていた・一致がないときは置き換えない", () => {
    expect(replaceInText("foo\n", [hit(1, "fooo")], /foo/gu, "x")).toEqual({ kind: "changed" });
    expect(replaceInText("foo\n", [hit(3, "foo")], /foo/gu, "x")).toEqual({ kind: "changed" });
    expect(replaceInText("foo\n", [hit(1, "foo", true)], /foo/gu, "x")).toEqual({ kind: "clipped" });
    expect(replaceInText("bar\n", [hit(1, "bar")], /foo/gu, "x")).toEqual({ kind: "none" });
  });

  it("置き換えに使う正規表現は、検索と同じ所に一致すると言えるときだけ作る", () => {
    const q = (text: string, over = {}) => ({ text, regex: false, whole_word: false, case_sensitive: true, ...over });
    expect(replacePattern(q("a.b"))?.test("axb")).toBe(false);
    expect(replacePattern(q("a.b"))?.test("a.b")).toBe(true);
    // 大文字と小文字を区別しないときも、Unicode の対応（Kelvin の記号）は使わない
    const k = replacePattern(q("k", { case_sensitive: false }))!;
    expect("K k \u212a".replace(k, "x")).toBe("x x \u212a");
    expect(replacePattern(q("a", { regex: true }))).toBeNull();
    expect(replacePattern(q("a", { whole_word: true }))).toBeNull();
    expect(replacePattern(q("ß", { case_sensitive: false }))).toBeNull();
    expect(replacePattern(q("ß"))?.test("ß")).toBe(true);
  });
});
