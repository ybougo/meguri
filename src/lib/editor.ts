/** ファイル・差分の表示に使う CodeMirror の共通の設定 */

import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { bracketMatching, foldGutter, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { EditorState, type Extension } from "@codemirror/state";
import { oneDark, oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { languageFor } from "./codeLanguages";

/** ターミナルと同じ背景・等幅フォントに合わせる */
const look = EditorView.theme(
  {
    "&": { height: "100%", fontSize: "13px", backgroundColor: "var(--term-bg)" },
    ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.5" },
    ".cm-gutters": { backgroundColor: "var(--term-bg)", borderRight: "1px solid #2c303a" },
    ".cm-panels": { fontFamily: "var(--font)" },
  },
  { dark: true },
);

export interface EditorOptions {
  /** 編集させない（差分の表示、UTF-8 として読めないファイル） */
  readOnly: boolean;
  /** 改行コード。CRLF のファイルは CRLF のまま保存する */
  lineSeparator?: string;
  /** Ctrl+S */
  onSave?: () => void;
  /** 差分の表示。変更の色を見やすくするため、現在行・選んだ語と同じ語・対応する括弧の強調を出さない */
  diff?: boolean;
}

export function viewerExtensions(path: string, opts: EditorOptions = { readOnly: true }): Extension[] {
  const save = opts.onSave;
  return [
    keymap.of(save ? [{ key: "Mod-s", preventDefault: true, run: () => (save(), true) }] : []),
    history(),
    keymap.of(historyKeymap),
    opts.lineSeparator ? EditorState.lineSeparator.of(opts.lineSeparator) : [],
    lineNumbers(),
    foldGutter(),
    opts.diff
      ? []
      : [highlightActiveLineGutter(), highlightActiveLine(), bracketMatching(), highlightSelectionMatches()],
    highlightSpecialChars(),
    drawSelection(),
    search({ top: true }),
    keymap.of([...searchKeymap, ...defaultKeymap]),
    EditorState.readOnly.of(opts.readOnly),
    EditorView.lineWrapping,
    oneDark,
    syntaxHighlighting(oneDarkHighlightStyle),
    look,
    languageFor(path),
  ];
}

/** 中身を差し替える（スクロールの位置は残す） */
export function replaceDoc(view: EditorView, text: string) {
  const top = view.scrollDOM.scrollTop;
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  view.scrollDOM.scrollTop = top;
}

/** 行（1 から）に移って真ん中に出す */
export function revealLine(view: EditorView, line: number) {
  const n = Math.min(Math.max(1, line), view.state.doc.lines);
  const pos = view.state.doc.line(n).from;
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
}
