/**
 * ファイルの表示で、HEAD から変わった行に印を付ける。
 * 変えた行は青、足した行は緑の線、消した行はその場所に赤の三角を出す。
 * 印を押すと、その塊の HEAD の内容を塊の上に小窓で出す（足した側は行の背景を緑にする）。
 * 編集するたびに差を取り直すので、保存する前の変更にも付く
 */

import { tr } from "$lib/i18n/i18n.svelte";
import { Chunk } from "@codemirror/merge";
import { lineDiffConfig } from "$lib/editor/lineDiff";
import {
  RangeSet,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type Text,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  gutter,
  GutterMarker,
  keymap,
  WidgetType,
  type BlockInfo,
  type DecorationSet,
} from "@codemirror/view";

/** HEAD の中身を入れ替える。null なら印を出さない（HEAD にないファイル・git の外のファイル） */
export const setOriginal = StateEffect.define<Text | null>();

/** 小窓を開く塊（塊の B 側の先頭の位置）。null なら閉じる */
const setPeek = StateEffect.define<number | null>();

type Kind = "modified" | "added" | "deleted";

interface QuickDiff {
  original: Text | null;
  chunks: readonly Chunk[];
  /** 小窓を開いている塊の fromB */
  peek: number | null;
}

function kindOf(c: Chunk): Kind {
  if (c.fromA === c.toA) return "added";
  if (c.fromB === c.toB) return "deleted";
  return "modified";
}

/** 位置 pos を含む塊（消しただけの塊は、その場所の行で拾う） */
function chunkAt(chunks: readonly Chunk[], doc: Text, from: number, to: number): Chunk | null {
  for (const c of chunks) {
    if (c.fromB === c.toB) {
      const at = doc.lineAt(Math.min(c.fromB, doc.length)).from;
      if (at >= from && at <= to) return c;
    } else if (c.fromB <= to && c.endB >= from) {
      return c;
    }
  }
  return null;
}

const diffField = StateField.define<QuickDiff>({
  create: () => ({ original: null, chunks: [], peek: null }),
  update(value, tr) {
    let { original, chunks, peek } = value;
    let rebuilt = false;
    for (const e of tr.effects) {
      if (e.is(setOriginal)) {
        original = e.value;
        chunks = original ? Chunk.build(original, tr.state.doc, lineDiffConfig) : [];
        rebuilt = true;
      } else if (e.is(setPeek)) {
        peek = e.value;
      }
    }
    if (tr.docChanged) {
      if (original && !rebuilt) chunks = Chunk.updateB(chunks, original, tr.state.doc, tr.changes, lineDiffConfig);
      if (peek !== null) peek = tr.changes.mapPos(peek);
    }
    // 開いている塊が消えた（元に戻した・中身が変わって塊が分かれた）ら、その場所の塊に移すか閉じる
    if (peek !== null && (tr.docChanged || rebuilt)) {
      const p = Math.min(peek, tr.state.doc.length);
      peek = chunkAt(chunks, tr.state.doc, p, p)?.fromB ?? null;
    }
    if (original === value.original && chunks === value.chunks && peek === value.peek) return value;
    return { original, chunks, peek };
  },
});

class ChangeMark extends GutterMarker {
  constructor(readonly kind: Kind) {
    super();
  }
  eq(other: ChangeMark) {
    return other.kind === this.kind;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = `cm-qd-mark cm-qd-${this.kind}`;
    return el;
  }
}

const MARKS: Record<Kind, ChangeMark> = {
  modified: new ChangeMark("modified"),
  added: new ChangeMark("added"),
  deleted: new ChangeMark("deleted"),
};

function buildMarks(state: EditorState): RangeSet<GutterMarker> {
  const { chunks } = state.field(diffField);
  const doc = state.doc;
  const builder = new RangeSetBuilder<GutterMarker>();
  for (const c of chunks) {
    const kind = kindOf(c);
    if (kind === "deleted") {
      const at = doc.lineAt(Math.min(c.fromB, doc.length)).from;
      builder.add(at, at, MARKS.deleted);
      continue;
    }
    for (let pos = c.fromB; pos <= Math.min(c.endB, doc.length);) {
      const line = doc.lineAt(pos);
      builder.add(line.from, line.from, MARKS[kind]);
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

const marksField = StateField.define<RangeSet<GutterMarker>>({
  create: (state) => buildMarks(state),
  update(marks, tr) {
    return tr.state.field(diffField).chunks === tr.startState.field(diffField).chunks ? marks : buildMarks(tr.state);
  },
});

/** 小窓を開いている塊を探す */
function peeked(state: EditorState): { chunk: Chunk; index: number; diff: QuickDiff } | null {
  const diff = state.field(diffField);
  if (diff.peek === null || !diff.original) return null;
  const index = diff.chunks.findIndex((c) => c.fromB === diff.peek);
  return index < 0 ? null : { chunk: diff.chunks[index], index, diff };
}

/** 塊の小窓を開き、見えるところまでスクロールする（同じ塊なら閉じる） */
function openPeek(view: EditorView, chunk: Chunk | null) {
  const current = view.state.field(diffField).peek;
  const next = chunk && chunk.fromB !== current ? chunk.fromB : null;
  view.dispatch({
    effects: [
      setPeek.of(next),
      ...(next === null ? [] : [EditorView.scrollIntoView(Math.min(next, view.state.doc.length), { y: "nearest" })]),
    ],
  });
}

/** 前・次の塊の小窓に移る（端まで行ったら反対の端に回る） */
function stepPeek(view: EditorView, step: 1 | -1) {
  const p = peeked(view.state);
  const chunks = view.state.field(diffField).chunks;
  if (!p || chunks.length === 0) return;
  const next = chunks[(p.index + step + chunks.length) % chunks.length];
  if (next.fromB === p.chunk.fromB) return;
  view.dispatch({
    effects: [
      setPeek.of(next.fromB),
      EditorView.scrollIntoView(Math.min(next.fromB, view.state.doc.length), { y: "center" }),
    ],
  });
}

/**
 * 塊を HEAD の内容に戻す変更（塊の中の文字単位の変更を 1 つずつ逆に当てる）。
 * @codemirror/merge は、変更の始まりが両側とも行の終わりだと塊を次の行から始めるので、塊の範囲が実際の変更と
 * 1 文字ずれることがある。塊の範囲で置き換えると、足した改行が残ったり、余分に消えたりするため
 */
export function revertChanges(
  chunk: Chunk,
  original: Text,
  lineBreak: string,
): { from: number; to: number; insert: string }[] {
  return chunk.changes.map((c) => ({
    from: chunk.fromB + c.fromB,
    to: chunk.fromB + c.toB,
    // 改行はエディタの改行の文字で入れる（CRLF のファイルに LF を混ぜない）
    insert: original.sliceString(chunk.fromA + c.fromA, chunk.fromA + c.toA, lineBreak),
  }));
}

/** 塊を HEAD の内容に戻す（エディタの中だけ。保存するまでファイルは変わらず、元に戻すで戻せる） */
function revertChunk(view: EditorView) {
  const p = peeked(view.state);
  if (!p?.diff.original || view.state.readOnly) return;
  view.dispatch({
    changes: revertChanges(p.chunk, p.diff.original, view.state.lineBreak),
    userEvent: "revert",
  });
  view.focus();
}

class PeekWidget extends WidgetType {
  constructor(
    readonly lines: string[],
    readonly added: number,
    readonly position: string,
    readonly canRevert: boolean,
  ) {
    super();
  }
  eq(other: PeekWidget) {
    return (
      other.added === this.added &&
      other.position === this.position &&
      other.canRevert === this.canRevert &&
      other.lines.length === this.lines.length &&
      other.lines.every((l, i) => l === this.lines[i])
    );
  }
  toDOM(view: EditorView) {
    const dom = document.createElement("div");
    dom.className = "cm-qd-peek";
    const bar = dom.appendChild(document.createElement("div"));
    bar.className = "cm-qd-bar";
    const title = bar.appendChild(document.createElement("span"));
    title.className = "cm-qd-title";
    title.textContent = tr("HEAD から: -{0} +{1}", this.lines.length, this.added);
    const pos = bar.appendChild(document.createElement("span"));
    pos.className = "cm-qd-pos";
    pos.textContent = this.position;
    const spacer = bar.appendChild(document.createElement("span"));
    spacer.className = "cm-qd-spacer";
    const button = (label: string, title: string, run: () => void) => {
      const b = bar.appendChild(document.createElement("button"));
      b.type = "button";
      b.textContent = label;
      b.title = title;
      // エディタが押した場所にカーソルを移さないようにする
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = (e) => {
        e.preventDefault();
        run();
      };
    };
    button("↑", tr("前の変更"), () => stepPeek(view, -1));
    button("↓", tr("次の変更"), () => stepPeek(view, 1));
    if (this.canRevert)
      button(tr("元に戻す"), tr("この変更を HEAD の内容に戻す（保存するまでファイルは変わりません）"), () =>
        revertChunk(view),
      );
    button("×", tr("閉じる（Esc）"), () => openPeek(view, null));
    if (this.lines.length > 0) {
      const body = dom.appendChild(document.createElement("div"));
      body.className = "cm-qd-old";
      for (const text of this.lines) {
        const line = body.appendChild(document.createElement("div"));
        line.className = "cm-qd-oldLine";
        line.textContent = text || "​";
      }
    }
    return dom;
  }
  ignoreEvent() {
    return true;
  }
}

const peekLine = Decoration.line({ class: "cm-qd-peekLine" });

function lineStarts(doc: Text, from: number, to: number): number[] {
  const starts: number[] = [];
  for (let pos = from; pos <= Math.min(to, doc.length);) {
    const line = doc.lineAt(pos);
    starts.push(line.from);
    pos = line.to + 1;
  }
  return starts;
}

function buildPeek(state: EditorState): DecorationSet {
  const p = peeked(state);
  if (!p?.diff.original) return Decoration.none;
  const { chunk, index, diff } = p;
  const doc = state.doc;
  const lines = chunk.fromA === chunk.toA ? [] : p.diff.original.sliceString(chunk.fromA, chunk.endA).split("\n");
  const starts = chunk.fromB === chunk.toB ? [] : lineStarts(doc, chunk.fromB, chunk.endB);
  const widget = new PeekWidget(lines, starts.length, `${index + 1} / ${diff.chunks.length}`, !state.readOnly);
  const builder = new RangeSetBuilder<Decoration>();
  const at = Math.min(chunk.fromB, doc.length);
  builder.add(at, at, Decoration.widget({ widget, block: true, side: -1 }));
  for (const from of starts) builder.add(from, from, peekLine);
  return builder.finish();
}

const peekField = StateField.define<DecorationSet>({
  create: (state) => buildPeek(state),
  update(deco, tr) {
    return tr.state.field(diffField) === tr.startState.field(diffField) ? deco.map(tr.changes) : buildPeek(tr.state);
  },
  provide: (f) => EditorView.decorations.from(f),
});

function onGutterDown(view: EditorView, line: BlockInfo): boolean {
  const { chunks } = view.state.field(diffField);
  const chunk = chunkAt(chunks, view.state.doc, line.from, line.to);
  if (!chunk) return false;
  openPeek(view, chunk);
  return true;
}

const look = EditorView.theme({
  ".cm-qd-gutter": { width: "7px" },
  ".cm-qd-gutter .cm-gutterElement": { position: "relative", cursor: "pointer" },
  ".cm-qd-mark": { position: "absolute", inset: "0 auto 0 1px", width: "3px" },
  ".cm-qd-gutter .cm-gutterElement:hover .cm-qd-mark": { width: "5px" },
  ".cm-qd-modified": { background: "#6cb6ff" },
  ".cm-qd-added": { background: "#3fb950" },
  // 消した行は、その場所（行の上の端）に右向きの三角を出す
  ".cm-qd-deleted": {
    top: "-5px",
    bottom: "auto",
    width: "0",
    height: "0",
    border: "5px solid transparent",
    borderLeftColor: "#f85149",
  },
  ".cm-qd-gutter .cm-gutterElement:hover .cm-qd-deleted": { width: "0" },
  ".cm-qd-peek": {
    margin: "4px 0",
    border: "1px solid var(--ink-line)",
    borderLeft: "3px solid #6cb6ff",
    borderRadius: "6px",
    background: "var(--ink-hover)",
    overflow: "hidden",
  },
  ".cm-qd-bar": {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    padding: "2px 6px",
    fontFamily: "var(--font)",
    fontSize: "12px",
    color: "var(--ink-muted)",
  },
  ".cm-qd-title": { color: "var(--ink-text)" },
  ".cm-qd-spacer": { flex: "1" },
  ".cm-qd-bar button": {
    padding: "0 8px",
    border: "1px solid var(--ink-line)",
    borderRadius: "6px",
    background: "transparent",
    color: "var(--ink-text)",
    font: "inherit",
    cursor: "pointer",
  },
  ".cm-qd-bar button:hover": { background: "var(--ink-border)" },
  ".cm-qd-old": { borderTop: "1px solid var(--ink-line)" },
  // 差分の表示と同じ赤・緑（DiffView の色）
  ".cm-qd-oldLine": {
    padding: "0 6px",
    background: "rgb(248 81 73 / 15%)",
    whiteSpace: "pre-wrap",
    wordBreak: "break-all",
  },
  ".cm-qd-peekLine": { backgroundColor: "rgb(63 185 80 / 13%) !important" },
});

/** 変わった行の印と、押すと出る小窓。HEAD の中身は setOriginal で渡す */
export function changeGutter(): Extension {
  return [
    diffField,
    marksField,
    peekField,
    gutter({
      class: "cm-qd-gutter",
      markers: (view) => view.state.field(marksField),
      domEventHandlers: { mousedown: onGutterDown },
    }),
    keymap.of([
      {
        key: "Escape",
        run: (view) => {
          if (view.state.field(diffField).peek === null) return false;
          openPeek(view, null);
          return true;
        },
      },
    ]),
    look,
  ];
}
