/** URL に使える文字（RFC 3986）。日本語の括弧などで URL を切る */
const URL_PATTERN = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g;

/**
 * ターミナルに出た文字の、at 文字目にある http・https の URL。なければ null。
 * 文の終わりの句読点や引用符と、対応のない閉じ括弧は URL に含めない（`(https://example.com).` の `).` など）
 */
export function urlAtOffset(text: string, at: number): string | null {
  for (const m of text.matchAll(URL_PATTERN)) {
    let url = m[0].replace(/[.,;:!?'"]+$/, "");
    while (url.endsWith(")") && count(url, "(") < count(url, ")")) url = url.slice(0, -1);
    if (at >= m.index && at < m.index + url.length) return url;
  }
  return null;
}

function count(text: string, char: string): number {
  return text.split(char).length - 1;
}

/** 検索欄に入れる文字の長さの上限 */
const MAX_SEED_CHARS = 200;

/** 選んだ文字のうち、検索欄に入れられるもの。複数行なら空（入れない）、長いものは切る */
export function findSeed(text: string): string {
  return /[\r\n]/.test(text) ? "" : text.slice(0, MAX_SEED_CHARS);
}
