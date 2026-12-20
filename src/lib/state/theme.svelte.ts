/**
 * 画面の明るさ（ライト・ダーク）。"system" なら OS の設定に合わせ、OS の設定が変わればすぐ切り替える。
 * 色は app.css の変数で決まり、`<html data-theme="dark">` のときにダークの値になる
 */

import { tr } from "$lib/i18n/i18n.svelte";

export type Theme = "system" | "light" | "dark";

export const THEMES: Theme[] = ["system", "light", "dark"];

let theme = $state<Theme>("system");
const osDark = window.matchMedia("(prefers-color-scheme: dark)");

function apply() {
  const dark = theme === "dark" || (theme === "system" && osDark.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

osDark.addEventListener("change", apply);
// 設定を読む前（画面を作る前）にも OS に合わせておく
apply();

export function getTheme(): Theme {
  return theme;
}

export function setTheme(value: string | undefined) {
  theme = THEMES.find((t) => t === value) ?? "system";
  apply();
}

export function themeLabel(t: Theme): string {
  return t === "system" ? tr("OS に合わせる") : t === "light" ? tr("ライト") : tr("ダーク");
}
