import { getCurrentWebview } from "@tauri-apps/api/webview";
import { call } from "./invoke";
import type { DroppedPaths } from "./bindings/DroppedPaths";

export type { DroppedPaths } from "./bindings/DroppedPaths";

/** エクスプローラーからウィンドウにファイルを落とす操作。位置は画面の座標（CSS の px） */
export type FileDrop =
  { kind: "over"; x: number; y: number } | { kind: "drop"; x: number; y: number; paths: string[] } | { kind: "leave" };

/**
 * エクスプローラーからファイルを落とす操作を受ける。Tauri の位置は物理ピクセルなので、画面の座標に直して渡す。
 * やめるときに呼ぶ関数を返す
 */
export function onFileDrop(handler: (drop: FileDrop) => void): Promise<() => void> {
  return getCurrentWebview().onDragDropEvent(({ payload }) => {
    const scale = window.devicePixelRatio || 1;
    if (payload.type === "leave") {
      handler({ kind: "leave" });
      return;
    }
    const x = payload.position.x / scale;
    const y = payload.position.y / scale;
    if (payload.type === "drop") handler({ kind: "drop", x, y, paths: payload.paths });
    else handler({ kind: "over", x, y });
  });
}

/**
 * 落としたファイル（Windows のパス）を、ターミナルのディストリビューション（分からなければ null）で読めるパスにして
 * 貼る文にする
 */
export function droppedPaths(paths: string[], distro: string | null): Promise<DroppedPaths> {
  return call("dropped_paths", { paths, distro });
}
