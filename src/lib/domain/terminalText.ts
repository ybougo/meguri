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

/** ターミナルの画面のマス（xterm.js の IBuffer のうち使うところ） */
export interface CellBuffer {
  getLine(y: number): { isWrapped: boolean; getCell(x: number): Cell | undefined } | undefined;
}

interface Cell {
  /** 2 マスを使う文字の、後ろのマスは 0 */
  getWidth(): number;
  getChars(): string;
}

/**
 * y 行 x 列のマスにある URL。なければ null。折り返した行はつなげ、2 マスを使う文字（日本語など）があってもマスと文字の
 * 位置がずれないように、マスごとに文字を読む
 */
export function urlAtCell(buf: CellBuffer, cols: number, y: number, x: number): string | null {
  let start = y;
  while (start > 0 && buf.getLine(start)?.isWrapped) start--;
  let text = "";
  let at = -1;
  for (let row = start; ; row++) {
    const line = buf.getLine(row);
    if (!line || (row > start && !line.isWrapped)) break;
    for (let col = 0; col < cols; col++) {
      const cell = line.getCell(col);
      if (!cell) break;
      if (row === y && col === x) at = text.length;
      if (cell.getWidth() === 0) continue;
      text += cell.getChars() || " ";
    }
  }
  return at < 0 ? null : urlAtOffset(text, at);
}

/**
 * クリップボードの文字のうち、ターミナルに貼るもの。改行とタブのほかの制御文字を除く（ESC を残すと、括弧付き貼り付けの
 * 終わり（ESC [201~）を文に仕込んで抜け出し、続きをキー入力として読ませられるため。Web ページからコピーした文字には
 * 見えない制御文字が入っていることがある）
 */
export function pastedText(text: string): string {
  return text.replace(/[^\P{Cc}\r\n\t]/gu, "");
}

/**
 * リンク（OSC 8）をただのクリックでコピーするときの文字。http・https でなければ null。リンクの中身は出力した側が自由に
 * 決められ、画面の文字とは別なので、空白などを符号にした形にする（シェルに貼ったときに、コマンドの区切りにならないように）
 */
export function copyableLink(uri: string): string | null {
  if (uri.length > 4096 || !URL.canParse(uri)) return null;
  const url = new URL(uri);
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return url.href.replace(/[^\w\-.~:/?#[\]@%+,=&]/g, (c) => encodeURIComponent(c).replace(/^[!'()*]$/, hex));
}

function hex(c: string): string {
  return `%${c.charCodeAt(0).toString(16).toUpperCase()}`;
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
