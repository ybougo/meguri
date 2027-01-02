import { describe, expect, it } from "vitest";
import { Reviews } from "$lib/state/repos.svelte";
import type { LineRef } from "$lib/domain/agent";

const ref = (path: string, line: number): LineRef => ({ path, side: "work", from: line, to: line, text: "" });

describe("レビューの途中の状態", () => {
  it("指示を worktree ごとにため、直す・取り消す・まとめて消すことができる", () => {
    const r = new Reviews();
    expect(r.add(1, "/r", ref("a.ts", 1), " 直す ")).toBe(1);
    expect(r.add(1, "/r", ref("b.ts", 2), "消す")).toBe(2);
    r.add(1, "/r-x", ref("c.ts", 3), "別の worktree");
    expect(r.list(1, "/r").map((d) => d.comment)).toEqual(["直す", "消す"]);

    const [first, second] = r.list(1, "/r");
    r.update(first.id, "名前を直す");
    r.remove(second.id);
    expect(r.list(1, "/r").map((d) => d.comment)).toEqual(["名前を直す"]);
    r.update(first.id, "  ");
    expect(r.list(1, "/r")).toEqual([]);

    r.clear(1, "/r-x");
    expect(r.list(1, "/r-x")).toEqual([]);
  });

  it("見終わった印は、ファイルが変わったら・一覧から消えたら外す", () => {
    const r = new Reviews();
    r.markViewed(1, "/r", "a.ts", "100");
    r.markViewed(1, "/r", "b.ts", "200");
    r.markViewed(1, "/r", "gone.ts", null);
    expect(r.isViewed(1, "/r", "a.ts")).toBe(true);
    expect(r.isViewed(1, "/r-x", "a.ts")).toBe(false);

    r.refreshViewed(
      1,
      "/r",
      ["a.ts", "b.ts"],
      new Map([
        ["a.ts", "100"],
        ["b.ts", "250"],
      ]),
    );
    expect(r.viewedFiles(1, "/r").map(([p, m]) => [p, m.stamp])).toEqual([["a.ts", "100"]]);
    r.unmarkViewed(1, "/r", "a.ts");
    expect(r.isViewed(1, "/r", "a.ts")).toBe(false);
  });

  it("まとめて送った指示は、届かなかったときに、ためた状態に戻せる", () => {
    const r = new Reviews();
    r.add(1, "/r", ref("a.ts", 1), "直す");
    r.markSent(1, "/r");
    expect(r.list(1, "/r")).toEqual([]);
    expect(r.sentList(1, "/r").map((d) => d.comment)).toEqual(["直す"]);
    r.add(1, "/r", ref("b.ts", 1), "新しい");
    r.restoreSent(1, "/r");
    expect(r.list(1, "/r").map((d) => d.comment)).toEqual(["直す", "新しい"]);
    expect(r.sentList(1, "/r")).toEqual([]);
    r.markSent(1, "/r");
    r.forgetSent(1, "/r");
    expect(r.sentList(1, "/r")).toEqual([]);
  });

  it("constructor のような名前のファイルを、印を付けていないのに見終わったとみなさない", () => {
    const r = new Reviews();
    expect(r.isViewed(1, "/r", "constructor")).toBe(false);
    r.markViewed(1, "/r", "constructor", "1");
    expect(r.isViewed(1, "/r", "constructor")).toBe(true);
    r.unmarkViewed(1, "/r", "constructor");
    expect(r.isViewed(1, "/r", "constructor")).toBe(false);
  });

  it("問い合わせている間に付け直した見終わった印は、古い答えで外さない", () => {
    const r = new Reviews();
    r.markViewed(1, "/r", "a.ts", "100");
    const marked = r.viewedFiles(1, "/r");
    r.unmarkViewed(1, "/r", "a.ts");
    r.markViewed(1, "/r", "a.ts", "200");
    r.refreshViewed(1, "/r", ["a.ts"], new Map([["a.ts", "150"]]), marked);
    expect(r.isViewed(1, "/r", "a.ts")).toBe(true);
  });

  it("同じ値で付け直した印も、付け直す前に始めた問い合わせの答えで外さない。選んだ送り先は worktree ごとに残す", () => {
    const r = new Reviews();
    r.markViewed(1, "/r", "a.ts", "100");
    const marked = r.viewedFiles(1, "/r");
    r.unmarkViewed(1, "/r", "a.ts");
    r.markViewed(1, "/r", "a.ts", "100");
    // 古い一覧には a.ts がなかった
    r.refreshViewed(1, "/r", [], new Map(), marked);
    expect(r.isViewed(1, "/r", "a.ts")).toBe(true);
    r.chooseDest(1, "/r", "term:3");
    expect(r.destOf(1, "/r")).toBe("term:3");
    expect(r.destOf(1, "/r-x")).toBeNull();
  });
});
