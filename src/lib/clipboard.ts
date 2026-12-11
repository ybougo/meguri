import { invoke } from "@tauri-apps/api/core";

/** クリップボードの文字。文字がない（画像だけなど）ときは null */
export async function readText(): Promise<string | null> {
  try {
    return await invoke<string | null>("clipboard_read_text");
  } catch {
    return navigator.clipboard.readText().catch(() => null);
  }
}

export async function writeText(text: string): Promise<void> {
  try {
    await invoke("clipboard_write_text", { text });
  } catch {
    await navigator.clipboard.writeText(text);
  }
}
