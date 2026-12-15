import { invoke } from "@tauri-apps/api/core";

/**
 * Meguri を見ていない（ウィンドウにフォーカスがない）ときに、タスクバーのボタンを点滅させて音を鳴らす。
 * 見ているときは何もしない（ステータスバーと印で分かる）
 */
export function alertUnseen() {
  if (document.hasFocus()) return;
  invoke("alert_unseen").catch(() => {});
}
