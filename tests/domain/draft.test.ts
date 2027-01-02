import { describe, expect, it } from "vitest";
import { draftAfter } from "$lib/domain/draft";

const key = (key: string, more = {}) => ({
  key,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  isComposing: false,
  ...more,
});

const idle = { lastKey: "", sinceText: Infinity, busy: false };

describe("入力欄に文が残っているかの見当", () => {
  it("文字・履歴・候補の確定は残るとみなし、文の入らないキーでは変えない", () => {
    for (const k of ["a", "あ", " ", "ArrowUp", "ArrowRight", "Tab"]) expect(draftAfter(key(k), idle)).toBe(true);
    for (const k of ["ArrowDown", "Escape", "Backspace", "F5", "Process", "Zenkaku", "KanaMode"]) {
      expect(draftAfter(key(k), idle)).toBeNull();
    }
    expect(draftAfter(key("Tab", { shiftKey: true }), idle)).toBeNull();
    expect(draftAfter(key("o", { ctrlKey: true }), idle)).toBeNull();
  });

  it("Enter と Ctrl+C では残らず、改行と変換の確定では残る", () => {
    expect(draftAfter(key("Enter"), idle)).toBe(false);
    expect(draftAfter(key("c", { ctrlKey: true }), idle)).toBe(false);
    expect(draftAfter(key("Enter", { shiftKey: true }), idle)).toBe(true);
    expect(draftAfter(key("Enter"), { ...idle, lastKey: "\\" })).toBe(true);
    expect(draftAfter(key("Enter", { isComposing: true }), idle)).toBe(true);
  });

  it("作業中の 1 文字や矢印は許可への答えと見なし、続けて打てば文と見なす", () => {
    const busy = { ...idle, busy: true };
    for (const k of ["1", "y", "ArrowUp", "Tab"]) expect(draftAfter(key(k), busy)).toBeNull();
    expect(draftAfter(key("b"), { ...busy, sinceText: 200 })).toBe(true);
    expect(draftAfter(key("Enter"), busy)).toBe(false);
  });
});
