import { tr } from "$lib/i18n/i18n.svelte";

interface Endings {
  lf: number;
  crlf: number;
  cr: number;
}

function endingsOf(text: string): Endings {
  const count = (re: RegExp) => text.match(re)?.length ?? 0;
  const crlf = count(/\r\n/g);
  return { lf: count(/\n/g) - crlf, crlf, cr: count(/\r/g) - crlf };
}

/**
 * 差分の表示に現れない違いを知らせる文（なければ空）。表示は改行の種類を区別せず、読めないバイトを同じ文字（U+FFFD）にするので、
 * 中身が変わっていても同じ行に見える。CR だけの改行は、シェルなどが改行とみなさず、コメントの次の行まで無効にする
 */
export function diffNotice(head: string, work: string): string {
  const notes: string[] = [];
  const [a, b] = [endingsOf(head), endingsOf(work)];
  const onlyEndings = head !== work && head.replace(/\r\n?/g, "\n") === work.replace(/\r\n?/g, "\n");
  const switched = (a.lf > 0 && a.crlf === 0 && b.crlf > 0) || (a.crlf > 0 && a.lf === 0 && b.lf > 0);
  if (b.cr > a.cr)
    notes.push(tr("CR だけの改行が増えています（{0} か所）。次の行とつながって読まれることがあります", b.cr - a.cr));
  else if (onlyEndings || switched) notes.push(tr("改行コード（LF・CRLF）が変わっています"));
  if (head.includes("\ufffd") || work.includes("\ufffd")) {
    notes.push(tr("UTF-8 として読めないバイトがあり、そこが変わっていても差分に出ないことがあります"));
  }
  return notes.join(" / ");
}
