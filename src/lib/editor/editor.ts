/** ファイル・差分の表示に使う CodeMirror の共通の設定 */

import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { bracketMatching, foldGutter, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches } from "@codemirror/search";
import { EditorState, Prec, type Extension } from "@codemirror/state";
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
import { tags } from "@lezer/highlight";
import { changeGutter } from "$lib/editor/changeGutter";
import { findExtensions, type FindHandlers } from "$lib/editor/find";
import { languageFor } from "$lib/editor/codeLanguages";

/** 地の文字の色。One Dark の既定（#abb2bf）は差分の背景色の上だと薄く見えるので、ターミナルの文字色に揃える */
const textColor = "var(--ink-text)";

/** ターミナルと同じ背景・等幅フォントに合わせる */
const look = EditorView.theme(
  {
    "&": { height: "100%", fontSize: "13px", backgroundColor: "var(--term-bg)" },
    ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.5" },
    ".cm-content": { color: textColor },
    ".cm-gutters": { backgroundColor: "var(--term-bg)", borderRight: "1px solid var(--ink-border)" },
    ".cm-panels": { fontFamily: "var(--font)" },
  },
  { dark: true },
);

/** One Dark が地の文字と同じ色を付ける語（定義される名前・区切り）も同じ色にする */
const brighterText = Prec.high(
  syntaxHighlighting(HighlightStyle.define([{ tag: [tags.definition(tags.name), tags.separator], color: textColor }])),
);

/**
 * 差分の表示では、One Dark の色分けのうち暗いもの（変数・キーワード・コメントなど）を明るくする。
 * 変わった行の背景（赤・緑）の上でも、文字と背景のコントラスト比が 5.5 以上になる
 */
const diffColors = Prec.high(
  syntaxHighlighting(
    HighlightStyle.define([
      { tag: tags.keyword, color: "#d898ea" },
      { tag: [tags.name, tags.deleted, tags.character, tags.propertyName, tags.macroName], color: "#f2939a" },
      { tag: [tags.function(tags.variableName), tags.labelName], color: "#6cb8f5" },
      { tag: [tags.color, tags.constant(tags.name), tags.standard(tags.name)], color: "#d9a574" },
      {
        tag: [tags.operator, tags.operatorKeyword, tags.url, tags.escape, tags.regexp, tags.special(tags.string)],
        color: "#5fc3cf",
      },
      { tag: [tags.meta, tags.comment], color: "#a3abbb" },
      { tag: tags.link, color: "#a3abbb", textDecoration: "underline" },
      { tag: tags.heading, fontWeight: "bold", color: "#f2939a" },
      { tag: [tags.atom, tags.bool, tags.special(tags.variableName)], color: "#d9a574" },
    ]),
  ),
);

/**
 * CodeMirror が既定では印を付けない、見えない文字と文の向きを変える文字（見た目と違う中身を、見直しで見落とさないように）。
 * 絵文字をつなぐ U+200D と、絵文字の形を選ぶ U+FE0F は、ふつうの文に出るので印を付けない
 */
export const HIDDEN_CHARS =
  /\u034f|[\u115f\u1160]|[\u17b4\u17b5]|[\u180b-\u180f]|[\u200c\u202a-\u202c]|[\u2060-\u206f]|[\u3164\uffa0]|[\ufe00-\ufe0e]|[\u{e0000}-\u{e0fff}]/gu;

export interface EditorOptions {
  /** 編集させない（差分の表示、UTF-8 として読めないファイル） */
  readOnly: boolean;
  /** 改行コード。CRLF のファイルは CRLF のまま保存する */
  lineSeparator?: string;
  /** Ctrl+S */
  onSave?: () => void;
  /** 差分の表示。変更の色を見やすくするため、現在行・選んだ語と同じ語・対応する括弧の強調を出さない */
  diff?: boolean;
  /** HEAD から変わった行に印を付ける（HEAD の中身は changeGutter の setOriginal で渡す） */
  changes?: boolean;
  /** 検索を検索のバー（FindBar）で出す。なければ CodeMirror の検索の画面 */
  find?: FindHandlers;
}

export function viewerExtensions(path: string, opts: EditorOptions = { readOnly: true }): Extension[] {
  const save = opts.onSave;
  return [
    keymap.of(save ? [{ key: "Mod-s", preventDefault: true, run: () => (save(), true) }] : []),
    history(),
    keymap.of(historyKeymap),
    opts.lineSeparator ? EditorState.lineSeparator.of(opts.lineSeparator) : [],
    lineNumbers(),
    opts.changes ? changeGutter() : [],
    foldGutter(),
    opts.diff
      ? []
      : [highlightActiveLineGutter(), highlightActiveLine(), bracketMatching(), highlightSelectionMatches()],
    highlightSpecialChars({ addSpecialChars: HIDDEN_CHARS }),
    drawSelection(),
    findExtensions(opts.find),
    keymap.of(defaultKeymap),
    EditorState.readOnly.of(opts.readOnly),
    EditorView.lineWrapping,
    oneDark,
    syntaxHighlighting(oneDarkHighlightStyle),
    brighterText,
    opts.diff ? diffColors : [],
    look,
    languageFor(path),
  ];
}

/**
 * 選んでいる行（1 から）と中身。何も選んでいなければ null。
 * 選んだ範囲が行の頭で終わるとき（行をまるごと選んだとき）は、その行は含めない
 */
export function selectedLines(state: EditorState): { from: number; to: number; text: string } | null {
  const sel = state.selection.main;
  if (sel.empty) return null;
  const doc = state.doc;
  const first = doc.lineAt(sel.from);
  let last = doc.lineAt(sel.to);
  if (last.from === sel.to && last.number > first.number) last = doc.line(last.number - 1);
  return { from: first.number, to: last.number, text: doc.sliceString(first.from, last.to) };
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
