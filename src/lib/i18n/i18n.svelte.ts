import { english } from "$lib/i18n/english";

export type Language = "ja" | "en";

let language = $state<Language>("en");

export function getLanguage(): Language {
  return language;
}

export function setLanguage(value: Language | undefined) {
  language = value === "ja" ? "ja" : "en";
  document.documentElement.lang = language;
}

/** 表示文を選び、{0} から順に引数を入れる */
export function tr(message: keyof typeof english, ...values: unknown[]): string {
  const text = language === "en" ? english[message] : message;
  return values.length === 0 ? text : text.replace(/\{(\d+)\}/g, (_, i) => String(values[Number(i)]));
}
