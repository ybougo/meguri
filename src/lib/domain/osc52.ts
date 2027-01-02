/** OSC 52 で受け取る文字の上限（base64 の長さ）。長いものは選んだ範囲ではないので読まない */
const MAX_PAYLOAD = 64 * 1024;

/**
 * OSC 52（`選択先;base64`）でクリップボードに送られた文字。問い合わせ（`?`）・読めないもの（base64 や UTF-8 として
 * 読めない・長すぎる）は null
 */
export function decodeOsc52(data: string): string | null {
  const i = data.indexOf(";");
  if (i < 0) return null;
  const payload = data.slice(i + 1);
  if (!payload || payload === "?" || payload.length > MAX_PAYLOAD) return null;
  try {
    const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
