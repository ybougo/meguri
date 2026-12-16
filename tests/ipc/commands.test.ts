import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { COMMAND_NAMES } from "$lib/ipc/commands";

describe("コマンドの一覧", () => {
  it("画面の Commands と、バックエンドの generate_handler! の一覧が同じ", () => {
    const lib = readFileSync(new URL("../../src-tauri/src/lib.rs", import.meta.url), "utf8");
    const handler = /generate_handler!\[([\s\S]*?)\]/.exec(lib)?.[1] ?? "";
    const backend = [...handler.matchAll(/(\w+)::(\w+)/g)].map((m) => m[2]).sort();
    expect(backend.length).toBeGreaterThan(0);
    expect(Object.keys(COMMAND_NAMES).sort()).toEqual(backend);
  });
});
