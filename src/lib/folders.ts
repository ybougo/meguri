import { invoke } from "@tauri-apps/api/core";

export interface WslHome {
  distro: string;
  home: string;
}

export interface Location {
  /** null なら既定のディストリビューション */
  distro: string | null;
  path: string;
}

/** 既定（または指定）のディストリビューション名とホームディレクトリ */
export function wslHome(distro: string | null = null): Promise<WslHome> {
  return invoke<WslHome>("wsl_home", { distro });
}

/** フォルダ選択ダイアログ。キャンセルなら null */
export function pickDirectory(distro: string | null, start: string | null): Promise<Location | null> {
  return invoke<Location | null>("pick_directory", { distro, start });
}
