import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalFind, type Searcher } from "$lib/state/terminalFind.svelte";

const OPTIONS = { caseSensitive: false, wholeWord: false, regex: false };

function setup(seq: number | null = 1, text: string | null = "前の文字") {
  const clip = { seq, text };
  const finder = new TerminalFind({ sequence: async () => clip.seq, readText: async () => clip.text });
  return { finder, clip };
}

describe("ターミナルの出力の検索", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("選んでいる文字を入れ、なければ中のプログラムが選んだ文字を入れる。打ったら捨てる", () => {
    const { finder } = setup();
    finder.receiveSelection("program");
    finder.open("selected");
    expect(finder.finding?.seed).toBe("selected");
    finder.open("");
    expect(finder.finding?.seed).toBe("program");
    finder.typed();
    finder.open("");
    expect(finder.finding?.seed).toBe("");
  });

  it("Ctrl+F の直後に届いた選択だけを後から入れる", () => {
    const { finder } = setup();
    finder.open("");
    vi.advanceTimersByTime(900);
    finder.receiveSelection("late");
    expect(finder.finding?.late).toBe("late");
    vi.advanceTimersByTime(200);
    finder.receiveSelection("too late");
    expect(finder.finding?.late).toBe("late");
  });

  it("押した後に書かれたクリップボードを、書かれるまで待って入れる", async () => {
    const { finder, clip } = setup();
    finder.mouseDown(true);
    await vi.advanceTimersByTimeAsync(0);
    finder.open("");
    await vi.advanceTimersByTimeAsync(500);
    expect(finder.finding?.late).toBe("");
    Object.assign(clip, { seq: 2, text: "copied" });
    await vi.advanceTimersByTimeAsync(300);
    expect(finder.finding?.late).toBe("copied");
  });

  it("変更番号が分からないときは文字で比べる", async () => {
    const { finder, clip } = setup(null);
    finder.mouseDown(true);
    await vi.advanceTimersByTimeAsync(0);
    finder.open("");
    await vi.advanceTimersByTimeAsync(300);
    expect(finder.finding?.late).toBe("");
    clip.text = "copied";
    await vi.advanceTimersByTimeAsync(300);
    expect(finder.finding?.late).toBe("copied");
  });

  it("打った・ほかのウィンドウに移った・時間が過ぎた後のクリップボードは入れない。Ctrl+C では待ち続ける", async () => {
    const after = async (act: (f: TerminalFind) => void, wait = 0) => {
      const { finder, clip } = setup();
      finder.mouseDown(true);
      act(finder);
      finder.open("");
      await vi.advanceTimersByTimeAsync(wait);
      Object.assign(clip, { seq: 2, text: "copied" });
      await vi.advanceTimersByTimeAsync(1000);
      return finder.finding?.late;
    };
    expect(await after((f) => f.typed(true))).toBe("copied");
    expect(await after((f) => f.typed())).toBe("");
    expect(await after((f) => f.forgetClipboard())).toBe("");
    expect(await after(() => {}, 3100)).toBe("");
  });

  it("条件が変わったら印を消してから探し、作れない正規表現は結果なしにする", () => {
    const { finder } = setup();
    const searcher = { findNext: vi.fn(() => true), findPrevious: vi.fn(() => true), clearDecorations: vi.fn() };
    finder.searcher = searcher satisfies Searcher;
    finder.open("");
    finder.find("a", OPTIONS, false, true);
    finder.find("ab", OPTIONS, true, false);
    expect(searcher.clearDecorations).toHaveBeenCalledTimes(1);
    expect(searcher.findPrevious).toHaveBeenCalledOnce();
    finder.showResults(-1, 1000);
    expect(finder.results).toEqual({ index: -1, count: 1000, more: true });
    searcher.findNext.mockImplementation(() => {
      throw new SyntaxError();
    });
    finder.find("(", { ...OPTIONS, regex: true }, false, true);
    expect(finder.results).toEqual({ index: -1, count: 0, more: false });
    finder.close();
    finder.showResults(0, 1);
    expect(finder.results).toBeNull();
  });
});
