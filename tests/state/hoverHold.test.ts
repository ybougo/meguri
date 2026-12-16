import { describe, expect, it } from "vitest";
import { HoverHold } from "$lib/state/hoverHold.svelte";

describe("一覧の並びを止めるか", () => {
  const never = () => {
    throw new Error("一覧の上にいないときは調べない");
  };

  it("ポインターが一覧の上にある間だけ止める", () => {
    const hold = new HoverHold();
    expect(hold.held).toBe(false);
    hold.pointerMove(true, never);
    expect(hold.held).toBe(true);
    // 重なったメニューや確認の上でも、その下が一覧なら止めたまま
    hold.pointerMove(false, () => true);
    expect(hold.held).toBe(true);
    hold.pointerMove(false, () => false);
    expect(hold.held).toBe(false);
    // 一覧の上にいなかったときは、重なりを調べない
    hold.pointerMove(false, never);
    expect(hold.held).toBe(false);
  });

  it("一覧が出たときにポインターがもう上にあれば止める", () => {
    const hold = new HoverHold();
    hold.start(true, true);
    expect(hold.held).toBe(true);
    hold.start(true, false);
    expect(hold.held).toBe(false);
  });

  it("フォーカスが外れたり、ポインターがウィンドウの外に出たら戻す", () => {
    const hold = new HoverHold();
    hold.pointerMove(true, never);
    hold.blur();
    expect(hold.held).toBe(false);
    hold.focus();
    expect(hold.held).toBe(true);
    hold.pointerLeftWindow();
    expect(hold.held).toBe(false);
  });

  it("キーを打ったら戻し、ポインターを動かしたら止め直す。修飾キーだけでは戻さない", () => {
    const hold = new HoverHold();
    hold.pointerMove(true, never);
    expect(hold.key("Control")).toBe(false);
    expect(hold.held).toBe(true);
    expect(hold.key("a")).toBe(true);
    expect(hold.held).toBe(false);
    hold.pointerMove(true, never);
    expect(hold.held).toBe(true);
  });

  it("メニューや確認を開いている間は、ポインターやキーにかかわらず止める", () => {
    let overlay = true;
    const hold = new HoverHold(() => overlay);
    expect(hold.held).toBe(true);
    // キーを打っても、開いている間は戻さない（メニューの中をキーで選ぶ）
    expect(hold.key("ArrowDown")).toBe(false);
    expect(hold.held).toBe(true);
    overlay = false;
    expect(hold.held).toBe(false);
  });
});
