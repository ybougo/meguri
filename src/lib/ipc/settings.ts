import { call } from "./invoke";
import type { Settings } from "./bindings/Settings";
import type { SavedLayout } from "$lib/domain/layout";

export type { RepoEntry } from "./bindings/RepoEntry";
export type { RepoTerminalPresets } from "./bindings/RepoTerminalPresets";
export type { Settings } from "./bindings/Settings";
export type { TerminalPreset } from "./bindings/TerminalPreset";

/**
 * 保存した設定。初めて起動したときは null。
 * 読めない項目はバックエンドで既定値にしてある。ファイルを読めないときは AppError（そのときは保存しない）
 */
export async function loadSettings(): Promise<AppSettings | null> {
  const settings = await call("load_settings");
  // 区画の並びはバックエンドでは形を決めずに保存しているので、ここで画面の形として受け取る（形は開き直すときに確かめる）
  return settings && { ...settings, layout: settings.layout as unknown as SavedLayout | null };
}

export function saveSettings(settings: AppSettings): Promise<void> {
  return call("save_settings", { settings: { ...settings, layout: settings.layout as unknown as Settings["layout"] } });
}

/** 画面で扱う設定（区画の並びを画面の形にしたもの） */
export type AppSettings = Omit<Settings, "layout"> & { layout: SavedLayout | null };
