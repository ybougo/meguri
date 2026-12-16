import { describe, expect, it } from "vitest";
import { decodeOsc52 } from "$lib/domain/osc52";

const encode = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

describe("OSC 52", () => {
  it("クリップボードに送られた文字を読む", () => {
    expect(decodeOsc52(`c;${encode("some-word")}`)).toBe("some-word");
    expect(decodeOsc52(`;${encode("日本語の行")}`)).toBe("日本語の行");
  });

  it("問い合わせ・読めないものは読まない", () => {
    for (const data of ["c;?", "c;", "c", "c;***", `c;${btoa("\xff\xfe")}`, `c;${"A".repeat(64 * 1024 + 4)}`]) {
      expect(decodeOsc52(data), data.slice(0, 20)).toBeNull();
    }
  });
});
