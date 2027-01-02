import { describe, expect, it } from "vitest";
import { agentCliOf, agentCliOfApp } from "$lib/domain/agent";
import { asKeyInput, inputState, parseReport, StatusRecords } from "$lib/domain/agentStatus";

describe("状態の知らせ（OSC 7501）", () => {
  it("名乗った名前を読み、最後に名乗った名前を状態に添える", () => {
    expect(parseReport("state=idle:app=claude-code")).toEqual({
      state: "idle",
      id: "",
      kind: null,
      app: "claude-code",
    });
    const records = new StatusRecords();
    records.apply(parseReport("state=working:app=codex")!);
    // 名乗らない報告でも、前に名乗った名前を残す
    records.apply(parseReport("state=blocked:kind=permission")!);
    expect(records.summary()).toEqual({ state: "blocked", kind: "permission", app: "codex" });
    records.apply(parseReport("state=clear")!);
    expect(records.summary()).toBeNull();
  });

  it("完了を印に出していても、ほかの記録が作業中なら入力を受けない", () => {
    const records = new StatusRecords();
    records.apply(parseReport("state=done")!);
    expect(inputState(records.summary(), null)).toBe("done");
    records.apply(parseReport("state=working:id=sub")!);
    expect(records.summary()?.state).toBe("done");
    expect(inputState(records.summary(), "idle")).toBe("working");
    records.apply(parseReport("state=clear:id=sub")!);
    expect(inputState(records.summary(), null)).toBe("done");
    expect(inputState(null, "idle")).toBe("idle");
  });

  it("問い合わせの答えを、ConPTY が中のプログラムに渡すキー入力の形にする", () => {
    expect(asKeyInput("\x1b]")).toBe("\x1b[0;0;27;1;0;1_\x1b[0;0;93;1;0;1_");
  });

  it("名乗った名前から CLI を決める（確かめたものだけ）", () => {
    expect(agentCliOfApp("claude-code")).toBe("claude");
    expect(agentCliOfApp("codex")).toBe("codex");
    expect(agentCliOfApp("copilot")).toBe("copilot");
    expect(agentCliOfApp("opencode")).toBe("opencode");
    expect(agentCliOfApp("antigravity")).toBe("agy");
    expect(agentCliOfApp("make")).toBeNull();
    expect(agentCliOfApp(null)).toBeNull();
    expect(agentCliOf("codex resume --last")).toBe("codex");
  });
});
