/**
 * 区画へのドラッグ＆ドロップ（VS Code のエディタのタブを端に落として分割するのと同じ）。
 *
 * HTML5 の drag & drop は WebView2 で Tauri のファイルのドロップと取り合うので、ポインターのイベントで作る。
 * ドラッグ中はターミナルにポインターのイベントを渡さない（中の CLI にマウスの操作を送らない）。
 */

import { zoneAt, type Zone } from "$lib/domain/layout";

/** ドラッグしているもの。tab は上段のリポジトリのタブから始めたもの（タブの列に落とすと並べ替える） */
export type DragSource =
  { kind: "term"; termId: number } | { kind: "worktree"; repoId: number; path: string; tab?: boolean };

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DropTarget {
  paneId: number;
  zone: Zone;
  /** 落としたときに区画が入る場所（画面の座標） */
  rect: Rect;
}

/** タブの並べ替え。index の前に入れる（タブの数なら末尾） */
export interface ReorderTarget {
  index: number;
  /** 入る位置に出す縦線（画面の座標） */
  rect: Rect;
}

/** ポインターがこれだけ動いたらドラッグを始める（それまではクリック） */
const THRESHOLD = 6;

class Drag {
  source = $state<DragSource | null>(null);
  label = $state("");
  x = $state(0);
  y = $state(0);
  reorder = $state<ReorderTarget | null>(null);
  /** 画面の座標にある区画と、その区画の矩形（画面の座標） */
  paneAt: (x: number, y: number) => { paneId: number; rect: Rect } | null = () => null;
  ondrop: (paneId: number, zone: Zone, source: DragSource) => void = () => {};
  /** 区画のその場所に落とすと、実際にはどこに入るか（真ん中に落としても区画を足すときがある）。枠はこの場所に出す */
  zoneFor: (paneId: number, zone: Zone, source: DragSource) => Zone = (_paneId, zone) => zone;
  /**
   * 落とす場所（枠を出す場所）。ポインターの位置から毎回求め直すので、ポインターを止めていても、区画の状態
   * （{@link zoneFor} が読むターミナルの終了など）が変われば枠も変わる（落としたときの結果と食い違わないように）
   */
  readonly target = $derived(this.source && !this.reorder ? this.targetAt(this.x, this.y, this.source) : null);
  /** 画面の座標がタブの列の上なら、並べ替えで入る位置。区画に落とすより先に見る */
  reorderAt: (x: number, y: number, source: DragSource) => ReorderTarget | null = () => null;
  onreorder: (index: number, source: DragSource) => void = () => {};

  /** pointerdown で呼ぶ。少し動いたらドラッグを始める。ボタンの上や左ボタン以外では始めない */
  start(e: PointerEvent, source: DragSource, label: string) {
    if (e.button !== 0 || (e.target as HTMLElement | null)?.closest("button, input")) return;
    const sx = e.clientX;
    const sy = e.clientY;
    let started = false;
    let canceled = false;

    const move = (ev: PointerEvent) => {
      if (canceled) return;
      if (!started) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < THRESHOLD) return;
        started = true;
        this.source = source;
        this.label = label;
        document.body.classList.add("dragging");
      }
      ev.preventDefault();
      this.x = ev.clientX;
      this.y = ev.clientY;
      this.reorder = this.reorderAt(ev.clientX, ev.clientY, source);
    };
    const finish = () => {
      this.source = null;
      this.reorder = null;
      document.body.classList.remove("dragging");
    };
    const end = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("keydown", key, true);
      if (!started) return;
      const dropped = !canceled && ev.type === "pointerup";
      const reorder = dropped ? this.reorderAt(ev.clientX, ev.clientY, source) : null;
      const target = dropped && !reorder ? this.targetAt(ev.clientX, ev.clientY, source) : null;
      finish();
      // ドラッグの後に起きるクリック（タブの選択など）は止める
      const stop = (c: MouseEvent) => {
        c.stopPropagation();
        c.preventDefault();
      };
      window.addEventListener("click", stop, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 0);
      if (reorder) this.onreorder(reorder.index, source);
      else if (target) this.ondrop(target.paneId, target.zone, source);
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !started) return;
      ev.preventDefault();
      ev.stopPropagation();
      canceled = true;
      finish();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("keydown", key, true);
  }

  private targetAt(x: number, y: number, source: DragSource): DropTarget | null {
    const hit = this.paneAt(x, y);
    if (!hit) return null;
    const { rect: r } = hit;
    const zone = this.zoneFor(hit.paneId, zoneAt(r, x, y), source);
    const halfW = r.w / 2;
    const halfH = r.h / 2;
    const rect: Rect =
      zone === "left"
        ? { ...r, w: halfW }
        : zone === "right"
          ? { ...r, x: r.x + halfW, w: halfW }
          : zone === "top"
            ? { ...r, h: halfH }
            : zone === "bottom"
              ? { ...r, y: r.y + halfH, h: halfH }
              : r;
    return { paneId: hit.paneId, zone, rect };
  }
}

export const drag = new Drag();
