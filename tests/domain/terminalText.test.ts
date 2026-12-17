import { describe, expect, it } from "vitest";
import { findSeed, urlAtOffset } from "$lib/domain/terminalText";

describe("ターミナルの URL", () => {
  const at = (text: string, part: string) => urlAtOffset(text, text.indexOf(part));

  it("指した所の URL を切り出す", () => {
    const text = "見て https://example.com/a?b=c#d と http://localhost:3000/x";
    expect(at(text, "example")).toBe("https://example.com/a?b=c#d");
    expect(at(text, "localhost")).toBe("http://localhost:3000/x");
    expect(at(text, "見て")).toBeNull();
    expect(at(text, " と")).toBeNull();
  });

  it("日本語の括弧や文の終わりの句読点・引用符は含めない", () => {
    expect(at("詳しくは（https://example.com/doc）へ", "example")).toBe("https://example.com/doc");
    expect(at("see https://example.com/a.", "example")).toBe("https://example.com/a");
    expect(at(`"https://example.com/q?x=1",`, "example")).toBe("https://example.com/q?x=1");
  });

  it("対応のない閉じ括弧は含めず、対応する括弧は残す", () => {
    expect(at("(https://example.com/a)", "example")).toBe("https://example.com/a");
    expect(at("https://en.wikipedia.org/wiki/Rust_(language)", "wikipedia")).toBe(
      "https://en.wikipedia.org/wiki/Rust_(language)",
    );
  });

  it("切り落とした句読点を指しても URL にしない", () => {
    const text = "https://example.com/a).";
    expect(urlAtOffset(text, text.length - 1)).toBeNull();
    expect(urlAtOffset(text, text.length - 2)).toBeNull();
  });

  it("http・https のほかは拾わない", () => {
    expect(at("file:///etc/passwd", "file")).toBeNull();
    expect(at("javascript:alert(1)", "javascript")).toBeNull();
  });
});

describe("検索欄に入れる文字", () => {
  it("1 行のものだけを入れ、長いものは切る", () => {
    expect(findSeed("some-word")).toBe("some-word");
    expect(findSeed("a\nb")).toBe("");
    expect(findSeed("a\r\nb")).toBe("");
    expect(findSeed("x".repeat(300))).toHaveLength(200);
  });
});
