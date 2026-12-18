import { describe, expect, it } from "vitest";
import { replaceInText } from "$lib/domain/replace";

const hit = (line: number, text: string, clipped = false) => ({ line, text, clipped });

describe("全文検索の置換", () => {
  it("一致した行だけを置き換え、ほかの行と改行はそのまま残す", () => {
    const text = "foo bar\r\nfoo\nkeep foo\n";
    const r = replaceInText(text, [hit(1, "foo bar\r"), hit(2, "foo")], /foo/gu, "$1", false);
    expect(r).toEqual({ kind: "ok", text: "$1 bar\r\n$1\nkeep foo\n", count: 2 });
  });

  it("正規表現なら $1 などを展開する", () => {
    const r = replaceInText("let a = 1;\n", [hit(1, "let a = 1;")], /let (\w+)/gu, "const $1", true);
    expect(r).toEqual({ kind: "ok", text: "const a = 1;\n", count: 1 });
  });

  it("前後を見る正規表現でも、組と名前付きの組と $$ を展開する", () => {
    const r = replaceInText("a=1 b=2\n", [hit(1, "a=1 b=2")], /(?<=\s|^)(?<k>\w)=(\d)/gu, "$<k>:$2$$", true);
    expect(r).toEqual({ kind: "ok", text: "a:1$ b:2$\n", count: 2 });
  });

  it("検索した後に書き換えられた・行を切っていた・一致がないときは置き換えない", () => {
    expect(replaceInText("foo\n", [hit(1, "fooo")], /foo/gu, "x", false)).toEqual({ kind: "changed" });
    expect(replaceInText("foo\n", [hit(3, "foo")], /foo/gu, "x", false)).toEqual({ kind: "changed" });
    expect(replaceInText("foo\n", [hit(1, "foo", true)], /foo/gu, "x", false)).toEqual({ kind: "clipped" });
    expect(replaceInText("bar\n", [hit(1, "bar")], /foo/gu, "x", false)).toEqual({ kind: "none" });
  });
});
