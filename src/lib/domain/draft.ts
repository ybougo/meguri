/** キーを押した後に、CLI の入力欄に文が残っているかの見当（入力欄の中身は読めないので、キーから決める） */

type Key = Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "metaKey" | "shiftKey" | "isComposing">;

/** キーを押したときの様子 */
export interface KeyContext {
  /** 直前に押したキー */
  lastKey: string;
  /** 直前に文字のキーを押してからの時間（ms） */
  sinceText: number;
  /** CLI が作業中（許可や質問の画面が出ていることもある。作業中としか知らせない CLI があるので、見分けられない） */
  busy: boolean;
}

/** 許可や質問の画面に 1 文字で答えたのか、文を打っているのかを分ける間隔（ms） */
const TYPING_MS = 1000;

/** 文字のキーか（IME の変換中の文字は、キーではなく beforeinput で分かる） */
export function isTextKey(e: Key): boolean {
  return [...e.key].length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey;
}

/** true なら文が残っているかもしれない、false なら送ったか消した、null なら前のまま */
export function draftAfter(e: Key, { lastKey, sinceText, busy }: KeyContext): boolean | null {
  // IME の変換を確定する Enter は、文を送らない
  if (e.isComposing) return true;
  const modified = e.ctrlKey || e.altKey || e.metaKey || e.shiftKey;
  // \ の後の Enter と、修飾キーつきの Enter は改行になる
  if (e.key === "Enter") return modified || lastKey === "\\";
  // Ctrl+C は入力欄を空にする
  if (e.ctrlKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === "c") return false;
  // 作業中の 1 文字だけのキーは、許可や質問への答えと見なす。続けて打てば文と見なす
  if (isTextKey(e)) return busy && sinceText > TYPING_MS ? null : true;
  // ↑（履歴）・→ と Tab（候補の確定）は文が入ることがある。作業中は選択肢の移動と見なす。ほかのキー（IME の切り替えなど）
  // では文は入らない
  return !busy && !modified && ["ArrowUp", "ArrowRight", "Tab"].includes(e.key) ? true : null;
}
