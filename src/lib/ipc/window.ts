import { getCurrentWindow } from "@tauri-apps/api/window";

/** 閉じる前に待つ時間の上限（画面の処理が止まっていても、ウィンドウを閉じられるように） */
const BEFORE_CLOSE_LIMIT_MS = 2000;

/**
 * ウィンドウを閉じる前に beforeClose を待つ（まとめて保存するために待っている設定を書き出すなど）。
 * 待つのは BEFORE_CLOSE_LIMIT_MS まで。やめるときに呼ぶ関数を返す
 */
export function onBeforeClose(beforeClose: () => Promise<void>): Promise<() => void> {
  return getCurrentWindow().onCloseRequested(async () => {
    const limit = new Promise<void>((resolve) => setTimeout(resolve, BEFORE_CLOSE_LIMIT_MS));
    await Promise.race([beforeClose().catch(() => {}), limit]);
  });
}
