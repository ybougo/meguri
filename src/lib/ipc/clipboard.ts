import { call } from "./invoke";

/** クリップボードの文字。文字がない（画像だけなど）ときは null */
export async function readText(): Promise<string | null> {
  try {
    return await call("clipboard_read_text");
  } catch {
    return navigator.clipboard.readText().catch(() => null);
  }
}

export async function writeText(text: string): Promise<void> {
  try {
    await call("clipboard_write_text", { text });
  } catch {
    await navigator.clipboard.writeText(text);
  }
}
