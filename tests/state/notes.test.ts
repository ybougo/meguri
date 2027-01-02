import { describe, expect, it, vi } from "vitest";
import { noteText, WorktreeNotes } from "$lib/state/repos.svelte";
import { sendToAgent, type AgentHost } from "$lib/state/agentRequests";
import type { TermTab } from "$lib/state/repos.svelte";
import { lineNote, lineSummary, type LineRef } from "$lib/domain/agent";

vi.mock("$lib/i18n/i18n.svelte", () => ({
  tr: (s: string, ...v: unknown[]) => s.replace(/\{(\d+)\}/g, (_, i) => String(v[Number(i)])),
}));

const repo = { distro: "Ubuntu", commonDir: "/r/.git" };

/** 対になっていないサロゲートがない */
const wellFormed = (s: string) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

describe("worktree のメモ", () => {
  it("長いメモは文字の途中で切らず、対になっていないサロゲートを残さない", () => {
    const text = noteText(`${"あ".repeat(198)}😀追加`);
    expect(Array.from(text)).toHaveLength(200);
    expect(text.endsWith("😀…")).toBe(true);
    expect(wellFormed(text)).toBe(true);
    expect(noteText("a\uD800b")).toBe("a\uFFFDb");
    expect(noteText(" 一行目\n\t二行目\u2028 ")).toBe("一行目 二行目");
  });

  it("先に始めた問い合わせの答えが後から届いても、作った worktree のメモを消さない", () => {
    const notes = new WorktreeNotes();
    notes.set(repo, "/r-x", "作成中", true);
    const before = notes.ticket();
    const after = notes.ticket();
    notes.sync(repo, ["/r", "/r-x"], after);
    expect(notes.list[0].pending).toBe(false);
    expect(notes.sync(repo, ["/r"], before)).toBe(false);
    expect(notes.get(repo, "/r-x")).toBe("作成中");
    // 消えたと分かっても、すぐには消さず、その後に始めた問い合わせで確かめてから消す
    expect(notes.sync(repo, ["/r"], notes.ticket())).toBe(true);
    expect(notes.get(repo, "/r-x")).toBe("作成中");
    expect(notes.sync(repo, ["/r"], notes.ticket())).toBe(false);
    expect(notes.get(repo, "/r-x")).toBe("");
  });

  it("後に始めた問い合わせが、作られる前の一覧を先に読んでいても、作った worktree のメモを消さない", () => {
    const notes = new WorktreeNotes();
    notes.set(repo, "/r-x", "作成中", true);
    const a = notes.ticket();
    const b = notes.ticket();
    // A は作った後に読み、B は作る前に読んだが、B の答えが後に届いた
    notes.sync(repo, ["/r", "/r-x"], a);
    expect(notes.sync(repo, ["/r"], b)).toBe(true);
    expect(notes.get(repo, "/r-x")).toBe("作成中");
    // 確かめるために取り直した一覧にはある
    notes.sync(repo, ["/r", "/r-x"], notes.ticket());
    expect(notes.sync(repo, ["/r"], notes.ticket())).toBe(true);
    expect(notes.get(repo, "/r-x")).toBe("作成中");
  });

  it("ほかのリポジトリのメモは、一覧に合わせても消さない", () => {
    const notes = new WorktreeNotes();
    notes.set({ distro: "Ubuntu", commonDir: "/s/.git" }, "/s-x", "別");
    notes.set({ distro: "Debian", commonDir: "/r/.git" }, "/r-x", "別の distro");
    notes.sync(repo, ["/r"], notes.ticket());
    expect(notes.list).toHaveLength(2);
  });

  it("新しく起動したエージェントに指示を渡すと、引用した中身を含めない要約をメモに入れる", () => {
    const ref: LineRef = { path: "a.ts", from: 3, to: 4, side: "head", text: "secret = 1" };
    const host = {
      agentTargets: vi.fn(() => ({ terms: [], preferred: null, others: [] })),
      pasteToTerminal: vi.fn(() => true),
      startAgent: vi.fn<AgentHost["startAgent"]>(() => true),
      notify: vi.fn(),
      chiefTermFor: () => undefined,
      askChief: () => false,
    } satisfies AgentHost;
    const prefs = { agentCli: "claude" as const, setAgentCli: vi.fn() };
    const text = lineNote(ref, "直して");
    expect(text).toContain("secret = 1");
    sendToAgent(host, prefs, 1, "/r", { text, summary: lineSummary(ref, "直して") }, "new:codex");
    const note = host.startAgent.mock.lastCall?.[4];
    expect(note).toEqual({ path: "/r", text: "a.ts:3-4（HEAD）: 直して", mode: "ifEmpty" });
    expect(note?.text).not.toContain("secret");
  });

  it("消えたかを確かめている間に同じ場所の作成を頼み直したら、一覧に出るまで消さないものに戻す", () => {
    const notes = new WorktreeNotes();
    notes.set(repo, "/r-x", "前の依頼");
    notes.sync(repo, ["/r", "/r-x"], notes.ticket());
    expect(notes.sync(repo, ["/r"], notes.ticket())).toBe(true);
    notes.set(repo, "/r-x", "新しい依頼", true);
    notes.sync(repo, ["/r"], notes.ticket());
    expect(notes.get(repo, "/r-x")).toBe("新しい依頼");
    expect(notes.list[0].pending).toBe(true);
  });

  it("後から届いた古い答えでも、一覧に出ていれば pending を外す（その後に消えたら消せるように）", () => {
    const notes = new WorktreeNotes();
    notes.set(repo, "/r-x", "作成中", true);
    const late = notes.ticket();
    notes.sync(repo, ["/r"], notes.ticket());
    notes.sync(repo, ["/r", "/r-x"], late);
    expect(notes.list[0].pending).toBe(false);
    notes.sync(repo, ["/r"], notes.ticket());
    notes.sync(repo, ["/r"], notes.ticket());
    expect(notes.list).toEqual([]);
  });

  it("同じ場所で作り直すとき、頼む前に始めた問い合わせの答えに前の worktree が載っていても pending を外さない", () => {
    const notes = new WorktreeNotes();
    const before = notes.ticket();
    notes.set(repo, "/r-x", "作り直し", true);
    notes.sync(repo, ["/r", "/r-x"], before);
    expect(notes.list[0].pending).toBe(true);
    notes.sync(repo, ["/r"], notes.ticket());
    notes.sync(repo, ["/r"], notes.ticket());
    expect(notes.get(repo, "/r-x")).toBe("作り直し");
    notes.sync(repo, ["/r", "/r-x"], notes.ticket());
    expect(notes.list[0].pending).toBe(false);
  });

  it("送り先のターミナルが閉じていて送れなかったら false を返す（ためた指示を消さないように）", () => {
    const host = {
      agentTargets: vi.fn(() => ({ terms: [], preferred: null, others: [] })),
      pasteToTerminal: vi.fn(() => false),
      startAgent: vi.fn<AgentHost["startAgent"]>(() => false),
      notify: vi.fn(),
      chiefTermFor: () => undefined,
      askChief: () => false,
    } satisfies AgentHost;
    const prefs = { agentCli: "claude" as const, setAgentCli: vi.fn() };
    expect(sendToAgent(host, prefs, 1, "/r", { text: "x", summary: "x" }, "term:5")).toBe(false);
    expect(sendToAgent(host, prefs, 1, "/r", { text: "x", summary: "x" }, "new:claude")).toBe(false);
  });

  it("指示を書いたのと別のディストリビューションで動くターミナルには貼らず、新しく起動するときはそのディストリビューションで開く", () => {
    const term = { id: 5, distro: "Debian" } as unknown as TermTab;
    const host = {
      agentTargets: vi.fn(() => ({ terms: [term], preferred: null, others: [] })),
      pasteToTerminal: vi.fn(() => true),
      startAgent: vi.fn<AgentHost["startAgent"]>(() => true),
      notify: vi.fn(),
      chiefTermFor: () => undefined,
      askChief: () => false,
    } satisfies AgentHost;
    const prefs = { agentCli: "claude" as const, setAgentCli: vi.fn() };
    expect(sendToAgent(host, prefs, 1, "/r", { text: "x", summary: "x" }, "term:5", "Ubuntu")).toBe(false);
    expect(host.pasteToTerminal).not.toHaveBeenCalled();
    sendToAgent(host, prefs, 1, "/r", { text: "x", summary: "x" }, "new:codex", "Ubuntu");
    expect(host.startAgent.mock.lastCall?.[5]).toBe("Ubuntu");
  });
});
