import { call } from "./invoke";

/** http・https のリンクを既定のブラウザで開く（ほかの形式はバックエンドが断る） */
export function openUrl(url: string): Promise<void> {
  return call("open_url", { url });
}
