/**
 * ファイル・差分の表示の検索。画面は検索のバー（ターミナルの出力の検索と共通の FindBar）で出し、CodeMirror の検索の画面は
 * 出さない。一致した所の強調（CodeMirror の search）は検索の画面を開いている間だけ出るので、中身を見せない画面を開いておく
 */

import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  search,
  SearchQuery,
  searchKeymap,
  searchPanelOpen,
  setSearchQuery,
} from "@codemirror/search";
import { Prec, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import type { FindOptions, FindQuery, FindResults } from "$lib/domain/find";

/** 一致を数える上限 */
const MAX_COUNT = 1000;

/** 検索のバーを開く・閉じる（FindBar を置いた部品が受ける） */
export interface FindHandlers {
  /** Ctrl+F。seed は選んでいた 1 行（なければ今の探す語） */
  onopen: (view: EditorView, seed: string) => void;
  /** エディタで Esc を押した（検索している間だけ）。閉じたら true */
  onclose: (view: EditorView) => boolean;
}

/** CodeMirror の検索の画面の代わりに開く、中身を見せない画面 */
function hiddenPanel() {
  const dom = document.createElement("div");
  dom.style.display = "none";
  return { dom, top: true };
}

/** 検索の設定。handlers がなければ CodeMirror の検索の画面をそのまま使う */
export function findExtensions(handlers?: FindHandlers): Extension[] {
  if (!handlers) return [search({ top: true }), keymap.of(searchKeymap)];
  return [
    search({ createPanel: hiddenPanel }),
    Prec.high(
      keymap.of([
        { key: "Mod-f", preventDefault: true, run: (v) => (handlers.onopen(v, findSeed(v)), true) },
        { key: "Escape", run: handlers.onclose },
      ]),
    ),
    // F3・Ctrl+G（次・前へ）などはそのまま使う
    keymap.of(searchKeymap.filter((b) => b.key !== "Mod-f" && b.key !== "Escape")),
    // 中身を見せない画面だけのとき、画面の並びの下の線を出さない
    EditorView.theme({ ".cm-panels-top": { borderBottom: "none" } }),
  ];
}

/** Ctrl+F で検索欄に入れる文字。選んでいる 1 行、なければ今探している語 */
function findSeed(view: EditorView): string {
  const sel = view.state.selection.main;
  const text = view.state.sliceDoc(sel.from, sel.to);
  if (text && !/[\r\n]/.test(text)) return text.slice(0, 200);
  return searchPanelOpen(view.state) ? getSearchQuery(view.state).search : "";
}

function toQuery(text: string, o: FindOptions): SearchQuery {
  return new SearchQuery({
    search: text,
    caseSensitive: o.caseSensitive,
    wholeWord: o.wholeWord,
    regexp: o.regex,
    literal: true,
  });
}

/** 探す語を決めて強調する（空なら強調を消す） */
function setQuery(view: EditorView, query: SearchQuery) {
  if (!query.search) {
    clearFind(view);
    return;
  }
  // 開くと選んでいる文字を探す語にするので、開いてから入れ替える
  if (!searchPanelOpen(view.state)) openSearchPanel(view);
  if (!query.eq(getSearchQuery(view.state))) view.dispatch({ effects: setSearchQuery.of(query) });
}

/**
 * 探す。move が next・prev ならそのほうの一致へ、near なら今の位置（選んでいる所の始め）から最初の一致へ（打っている間。
 * 打つたびに先へ進まないように）、none なら動かない（読み直した後に強調だけ戻すとき）
 */
export function applyFind(
  view: EditorView,
  text: string,
  options: FindOptions,
  move: "next" | "prev" | "near" | "none",
) {
  const query = toQuery(text, options);
  setQuery(view, query);
  if (!query.search || !query.valid) return;
  if (move === "near") {
    view.dispatch({ selection: { anchor: view.state.selection.main.from } });
    findNext(view);
  } else if (move === "next") {
    findNext(view);
  } else if (move === "prev") {
    findPrevious(view);
  }
}

/**
 * 全文検索から開いたとき: 探した語を強調し、その行の最初の一致を選んで真ん中に出す（行に一致がなければ行の頭）
 */
export function showMatch(view: EditorView, find: FindQuery, line: number) {
  const query = toQuery(find.text, find);
  setQuery(view, query);
  const doc = view.state.doc;
  const target = doc.line(Math.min(Math.max(1, line), doc.lines));
  let from = target.from;
  let to = target.from;
  if (query.valid) {
    const found = query.getCursor(view.state, target.from, target.to).next();
    if (!found.done) ({ from, to } = found.value);
  }
  view.dispatch({ selection: { anchor: from, head: to }, effects: EditorView.scrollIntoView(from, { y: "center" }) });
}

/** 強調を消す */
export function clearFind(view: EditorView) {
  closeSearchPanel(view);
}

/** 開いているファイルの一致を置き換える。編集と元に戻す処理は CodeMirror に任せる */
export function replaceFind(view: EditorView, replacement: string, all: boolean) {
  if (view.state.readOnly || !searchPanelOpen(view.state)) return;
  const query = getSearchQuery(view.state);
  if (!query.valid) return;
  setQuery(view, new SearchQuery({ ...query, replace: replacement }));
  (all ? replaceAll : replaceNext)(view);
}

/** 探している語（強調していなければ null）。読み直して状態を作り直した後に戻すのに使う */
export function currentFind(view: EditorView): FindQuery | null {
  if (!searchPanelOpen(view.state)) return null;
  const q = getSearchQuery(view.state);
  if (!q.search) return null;
  return { text: q.search, caseSensitive: q.caseSensitive, wholeWord: q.wholeWord, regex: q.regexp };
}

/** 一致の数と、選んでいる一致の番号（強調していなければ null） */
export function findResults(view: EditorView): FindResults | null {
  const query = getSearchQuery(view.state);
  if (!searchPanelOpen(view.state) || !query.search) return null;
  if (!query.valid) return { index: -1, count: 0, more: false };
  const sel = view.state.selection.main;
  const cursor = query.getCursor(view.state);
  let count = 0;
  let index = -1;
  for (let r = cursor.next(); !r.done; r = cursor.next()) {
    if (count >= MAX_COUNT) return { index: -1, count, more: true };
    if (r.value.from === sel.from && r.value.to === sel.to) index = count;
    count++;
  }
  return { index, count, more: false };
}
