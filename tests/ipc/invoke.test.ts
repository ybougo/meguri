import { describe, expect, it } from "vitest";
import { AppError, isAppError, toAppError } from "$lib/ipc/invoke";

describe("バックエンドのエラー", () => {
  it("{ code, message } を種類つきのエラーにする", () => {
    const e = toAppError({ code: "not_found", message: "開けません: x" });
    expect(isAppError(e, "not_found")).toBe(true);
    expect(isAppError(e, "conflict")).toBe(false);
    expect(String(e)).toBe("開けません: x");
  });

  it("文字列や知らない形は other にする", () => {
    expect(toAppError("失敗").code).toBe("other");
    expect(String(toAppError("失敗"))).toBe("失敗");
    expect(toAppError(new Error("x")).message).toBe("x");
    expect(toAppError(42).message).toBe("42");
    const same = new AppError("stale", "s");
    expect(toAppError(same)).toBe(same);
  });
});
