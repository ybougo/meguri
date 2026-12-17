import type { Rect } from "$lib/state/drag.svelte";

/**
 * 区画の要素と位置。ターミナルとファイル・差分は区画の中に置かず、右側全体に重ねた層に置いて区画の本体の位置に
 * 合わせる（区画を分けたり移したりしても、ターミナル（xterm.js とシェル）やエディタを作り直さずに済む）。
 * 区画の要素は use:trackPane / use:trackBody で登録し、本体の位置を bodyRects で知らせる
 */
export class PaneGeometry {
  /** 区画の本体の位置（右側の左上から） */
  bodyRects = $state<Record<number, Rect>>({});

  // 要素の登録だけに使い、画面の描き直しのきっかけにはしない（位置は bodyRects で知らせる）
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  private paneEls = new Map<number, HTMLElement>();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  private bodyEls = new Map<number, HTMLElement>();
  /** 位置の基準（右側全体） */
  private root: HTMLElement | null = null;
  private observer = new ResizeObserver(() => this.measure());

  /** 位置の基準になる要素（右側全体）を決める。やめるときに呼ぶ関数を返す */
  observeRoot(el: HTMLElement): () => void {
    this.root = el;
    this.observer.observe(el);
    return () => {
      this.observer.disconnect();
      this.root = null;
    };
  }

  // 区画が 1 つから 2 つになるときなどは、同じ区画の要素が作り直される。新しい要素の登録が古い要素の後始末より
  // 先に来ることがあるので、後始末では自分が登録したままのときだけ消す
  // 同じ要素が別の区画に使い回されたときは、ID を付け替える（update）

  /** 区画全体の要素（ドラッグの落とし先を探すのに使う） */
  trackPane = (el: HTMLElement, id: number) => {
    const els = this.paneEls;
    els.set(id, el);
    return {
      update(next: number) {
        if (els.get(id) === el) els.delete(id);
        id = next;
        els.set(id, el);
      },
      destroy() {
        if (els.get(id) === el) els.delete(id);
      },
    };
  };

  /** 区画の本体の要素（ターミナルとファイル・差分を重ねる場所） */
  trackBody = (el: HTMLElement, id: number) => {
    const els = this.bodyEls;
    const measure = () => this.measure();
    els.set(id, el);
    this.observer.observe(el);
    measure();
    return {
      update(next: number) {
        if (els.get(id) === el) els.delete(id);
        id = next;
        els.set(id, el);
        measure();
      },
      destroy: () => {
        this.observer.unobserve(el);
        if (els.get(id) === el) els.delete(id);
        measure();
      },
    };
  };

  /**
   * 画面の座標にある区画と、その区画の位置。位置は要素から測るが、測り直した記録（bodyRects）も読んでおく。
   * ドラッグ中の枠（$derived）が、ポインターを止めている間に区画の並びや大きさが変わったときも求め直すように
   */
  paneAt(x: number, y: number): { paneId: number; rect: Rect } | null {
    void this.bodyRects;
    for (const [paneId, el] of this.paneEls) {
      const r = el.getBoundingClientRect();
      if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) {
        return { paneId, rect: { x: r.left, y: r.top, w: r.width, h: r.height } };
      }
    }
    return null;
  }

  private measure() {
    if (!this.root) return;
    const base = this.root.getBoundingClientRect();
    const next: Record<number, Rect> = {};
    for (const [id, el] of this.bodyEls) {
      const r = el.getBoundingClientRect();
      next[id] = { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height };
    }
    this.bodyRects = next;
  }
}
