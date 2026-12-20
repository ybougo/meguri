import { describe, expect, it } from "vitest";
import { agentCliOf, agentCliOfApp } from "$lib/domain/agent";
import { parseReport, StatusRecords } from "$lib/domain/agentStatus";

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

  it("名乗った名前から CLI を決める（確かめたものだけ）", () => {
    expect(agentCliOfApp("claude-code")).toBe("claude");
    expect(agentCliOfApp("codex")).toBe("codex");
    expect(agentCliOfApp("copilot")).toBeNull();
    expect(agentCliOfApp(null)).toBeNull();
    expect(agentCliOf("codex resume --last")).toBe("codex");
  });
});
