/**
 * 差分の表示で、行の文字がすべて変わった行（まるごと足した行・消した行）を見分ける。
 * @codemirror/merge は塊の中の変化すべてに「変わった文字」の印を付けるので、まるごと変わった行も行全体が強調される。
 * GitHub と同じく、まるごと変わった行は行の背景だけにし、一部だけ変わった行で変わった所を強調するため、
 * その行に cm-wholeLineChange を付ける（色は DiffView の CSS で分ける）
 */

import { getChunks } from "@codemirror/merge";
import { RangeSetBuilder, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";

const WHOLE = "cm-wholeLineChange";
const wholeLine = Decoration.line({ class: WHOLE });

/**
 * 行の空白でない文字が、すべて変化の範囲（文書の位置。前から並び、重ならない）に入っているかを調べる関数を作る。行は前から順に
 * 渡す。範囲を前から 1 度だけたどるので、変化の多い塊に長い行があっても、かかる時間は長さに比例する
 */
function wholeChangeTester(ranges: [number, number][]): (text: string, lineFrom: number) => boolean {
  let at = 0;
  return (text, lineFrom) => {
    for (let i = 0; i < text.length; i++) {
      if (/\s/.test(text[i])) continue;
      const pos = lineFrom + i;
      while (at < ranges.length && ranges[at][1] <= pos) at++;
      if (at === ranges.length || pos < ranges[at][0]) return false;
    }
    return true;
  };
}

/** まるごと変わった行の先頭の位置（編集の画面の行。左右に並べる表示の両側と、1 列の表示の足した側） */
export function wholeLineStarts(state: EditorState): number[] {
  const starts: number[] = [];
  const info = getChunks(state);
  if (!info) return starts;
  const isA = info.side === "a";
  const doc = state.doc;
  for (const chunk of info.chunks) {
    const from = isA ? chunk.fromA : chunk.fromB;
    const to = Math.min(isA ? chunk.toA : chunk.toB, doc.length + 1);
    const ranges = chunk.changes.map((c): [number, number] =>
      isA ? [from + c.fromA, from + c.toA] : [from + c.fromB, from + c.toB],
    );
    const whollyChanged = wholeChangeTester(ranges);
    for (let pos = from; pos < to && pos <= doc.length;) {
      const line = doc.lineAt(pos);
      if (whollyChanged(line.text, line.from)) starts.push(line.from);
      pos = line.to + 1;
    }
  }
  return starts;
}

function build(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const at of wholeLineStarts(view.state)) builder.add(at, at, wholeLine);
  return builder.finish();
}

/**
 * 1 列の表示で消した行（部品として描かれる .cm-deletedLine）。文字の印（.cm-deletedText）が空白でない文字を
 * すべて覆っていれば、まるごと消した行
 */
function markDeletedLines(root: HTMLElement) {
  const solid = (s: string | null) => (s ?? "").replace(/\s/g, "").length;
  for (const line of root.querySelectorAll<HTMLElement>(".cm-deletedChunk .cm-deletedLine")) {
    const changed = [...line.querySelectorAll(".cm-deletedText")].reduce((n, el) => n + solid(el.textContent), 0);
    line.classList.toggle(WHOLE, changed >= solid(line.textContent));
  }
}

export const wholeLineChanges: Extension = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    view: EditorView;
    constructor(view: EditorView) {
      this.view = view;
      this.decorations = build(view);
      this.markLater();
    }
    update(u: ViewUpdate) {
      const changed = u.docChanged || getChunks(u.state)?.chunks !== getChunks(u.startState)?.chunks;
      if (changed) this.decorations = build(u.view);
      if (changed || u.viewportChanged) this.markLater();
    }
    /** 消した行の部品は描き直しのたびに作られるので、描いた後に印を付け直す */
    markLater() {
      this.view.requestMeasure({ read: () => null, write: () => markDeletedLines(this.view.dom) });
    }
  },
  { decorations: (v) => v.decorations },
);
