import { describe, expect, it } from "vitest";
import { replaceBlockers, replaceInText, replacePattern } from "$lib/domain/replace";

const hit = (line: number, text: string, clipped = false) => ({ line, text, clipped });

describe("全文検索の置換", () => {
  it("置き換えられない検索では、変える設定を条件どおりに挙げる", () => {
    const q = { text: "x", regex: false, whole_word: false, case_sensitive: true };
    expect(replaceBlockers(q)).toEqual([]);
    expect(replacePattern(q)).not.toBeNull();
    // Aa がオンでも、正規表現・単語単位がオンなら、そちらをオフにするよう挙げる
    expect(replaceBlockers({ ...q, regex: true, whole_word: true })).toEqual(["word", "regex"]);
    expect(replaceBlockers({ ...q, case_sensitive: false })).toEqual(["case"]);
    expect(replacePattern({ ...q, case_sensitive: false })).toBeNull();
  });

  it("一致した行だけを文字どおりに置き換え、ほかの行と改行はそのまま残す", () => {
    const text = "foo bar\r\nfoo\nkeep foo\n";
    const r = replaceInText(text, [hit(1, "foo bar"), hit(2, "foo")], /foo/gu, "$1");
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

  it("置き換えに使う正規表現は、大文字と小文字を区別する文字どおりの、単語単位でない検索だけで作る", () => {
    const q = (text: string, over = {}) => ({ text, regex: false, whole_word: false, case_sensitive: true, ...over });
    expect(replacePattern(q("a.b"))?.test("axb")).toBe(false);
    expect(replacePattern(q("a.b"))?.test("a.b")).toBe(true);
    expect(replacePattern(q("ß"))?.test("ß")).toBe(true);
    // 大文字と小文字を区別しない grep は ſ を s と同じに見るので、置き換えない
    expect(replacePattern(q("s", { case_sensitive: false }))).toBeNull();
    expect(replacePattern(q("a", { regex: true }))).toBeNull();
    expect(replacePattern(q("a", { whole_word: true }))).toBeNull();
  });

  it("行の終わりの CR が増えていたら、検索した後に書き換えられたものとして置き換えない", () => {
    expect(replaceInText("foo\r\r\n", [hit(1, "foo")], /foo/gu, "x")).toEqual({ kind: "changed" });
    expect(replaceInText("foo\r\n", [hit(1, "foo")], /foo/gu, "x")).toEqual({ kind: "ok", text: "x\r\n", count: 1 });
  });
});
