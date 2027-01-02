import { describe, expect, it } from "vitest";
import { OutputThrottle, type Timers } from "$lib/domain/outputThrottle";

/** 進めた時刻でタイマーを動かす */
function clock() {
  let now = 0;
  let pending: { at: number; fn: () => void } | null = null;
  const timers: Timers = {
    now: () => now,
    set: (fn, ms) => (pending = { at: now + ms, fn }),
    clear: () => (pending = null),
  };
  const advance = (to: number) => {
    now = to;
    if (pending && pending.at <= now) {
      const { fn } = pending;
      pending = null;
      fn();
    }
  };
  return { timers, advance };
}

describe("出力の知らせの間引き", () => {
  it("間隔の中の出力はまとめ、間隔の終わりに受け取った時点の時刻で知らせる", () => {
    const { timers, advance } = clock();
    const got: [number, boolean][] = [];
    const t = new OutputThrottle(1000, (at, hidden) => got.push([at, hidden]), timers);
    t.record(true);
    advance(100);
    t.record(true);
    advance(300);
    t.record(true);
    expect(got).toEqual([[0, false]]);
    advance(1000);
    expect(got).toEqual([
      [0, false],
      [300, false],
    ]);
  });

  it("見えていない間の出力かは受け取った時点で決め、表に出ているかが変わったら待たずに知らせる", () => {
    const { timers, advance } = clock();
    const got: [number, boolean][] = [];
    const t = new OutputThrottle(1000, (at, hidden) => got.push([at, hidden]), timers);
    t.record(true);
    advance(200);
    t.record(true);
    // 見えている間の出力を、裏に回してから知らせても「見ていない」にしない
    t.reset();
    expect(got).toEqual([
      [0, false],
      [200, false],
    ]);
    // 裏に回った直後の出力はすぐに知らせる
    advance(300);
    t.record(false);
    expect(got.at(-1)).toEqual([300, true]);
    advance(400);
    t.record(false);
    t.reset();
    expect(got.at(-1)).toEqual([400, true]);
  });
});
