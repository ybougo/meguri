import { describe, expect, it, vi } from "vitest";

const invoked: { command: string; args: unknown }[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: unknown) => {
    invoked.push({ command, args });
    return null;
  }),
}));

const { AppError, call, isAppError, pinDefaultDistro, toAppError } = await import("$lib/ipc/invoke");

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

describe("既定のディストリビューション", () => {
  it("既定のものを指す呼び出しは、起動したときの名前で呼ぶ（既定を調べる wsl_home は除く）", async () => {
    pinDefaultDistro("Ubuntu");
    await call("repo_status", { distro: null, path: "/r" });
    await call("repo_status", { distro: "Debian", path: "/r" });
    await call("wsl_home", { distro: null });
    await call("pty_open", {
      req: { distro: null, cwd: "/r", cols: 80, rows: 24, startupCommand: null },
      onEvent: {} as never,
    });
    expect(invoked.map((i) => i.args)).toMatchObject([
      { distro: "Ubuntu" },
      { distro: "Debian" },
      { distro: null },
      { req: { distro: "Ubuntu" } },
    ]);
    pinDefaultDistro(null);
  });
});
