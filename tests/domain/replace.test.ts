import { describe, expect, it } from "vitest";
import { replaceInText } from "$lib/domain/replace";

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
});
