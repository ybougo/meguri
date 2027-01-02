import { call } from "./invoke";

/** クリップボードの文字。文字がない（画像だけなど）ときは null */
export async function readText(): Promise<string | null> {
  try {
    return await call("clipboard_read_text");
  } catch {
    return navigator.clipboard.readText().catch(() => null);
  }
}

/** クリップボードの変更番号（書かれるたびに増える。同じ文字を書き直しても変わる）。分からないときは null */
export async function clipboardSequence(): Promise<number | null> {
  return call("clipboard_sequence").catch(() => null);
}

/**
 * クリップボードの画像を、ディストリビューションの一時フォルダに PNG で置き、ターミナルに貼る文（引用したパスと空白）を
 * 返す。画像がなければ null
 */
export function pasteImage(distro: string | null): Promise<string | null> {
  return call("clipboard_paste_image", { distro });
}

export async function writeText(text: string): Promise<void> {
  try {
    await call("clipboard_write_text", { text });
  } catch {
    await navigator.clipboard.writeText(text);
  }
}
