import { describe, expect, it, vi } from "vitest";
import { diffNotice } from "$lib/domain/diffNotice";

vi.mock("$lib/i18n/i18n.svelte", () => ({
  tr: (s: string, ...v: unknown[]) => s.replace(/\{(\d+)\}/g, (_, i) => String(v[Number(i)])),
}));

describe("差分の表示に現れない違い", () => {
  it("改行の種類の違いと、読めないバイトを知らせる", () => {
    expect(diffNotice("a\nb\n", "a\nc\n")).toBe("");
    expect(diffNotice("a\r\nb\r\n", "a\r\nb\r\nc\r\n")).toBe("");
    expect(diffNotice("", "a\r\n")).toBe("");
    expect(diffNotice("# x\nrm\n", "# x\rrm\n")).toContain("CR だけの改行が増えています（1 か所）");
    expect(diffNotice("a\nb\n", "a\r\nb\n")).toContain("改行コード");
    expect(diffNotice("a\n", "b\r\n")).toContain("改行コード");
    expect(diffNotice("\ufffd\n", "\ufffd\n")).toContain("UTF-8");
  });
});
