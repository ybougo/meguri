import { call } from "./invoke";
import type { Location, WslHome } from "./commands";

export type { Location, WslHome } from "./commands";
export { pinDefaultDistro } from "./invoke";

/** 既定（または指定）のディストリビューション名とホームディレクトリ */
export function wslHome(distro: string | null = null): Promise<WslHome> {
  return call("wsl_home", { distro });
}

/** フォルダ選択ダイアログ。キャンセルなら null */
export function pickDirectory(distro: string | null, start: string | null): Promise<Location | null> {
  return call("pick_directory", { distro, start });
}
