/** pinned（key の列）にあるものを、その順で先頭に集める。ほかは items の順のまま後ろに続ける */
export function pinnedFirst<T>(items: T[], pinned: readonly string[], key: (item: T) => string): T[] {
  const top = pinned.flatMap((name) => items.filter((it) => key(it) === name));
  return [...top, ...items.filter((it) => !pinned.includes(key(it)))];
}

/**
 * items を、前に覚えた並び（order。key の列）のとおりに並べる。order にないもの（新しく増えたもの）は items の順で後ろに、
 * items にないもの（消えたもの）は除く。マウスを乗せている間に一覧が並べ替わって、クリックしようとした行が動かないようにする
 */
export function keepOrder<T>(items: T[], order: readonly string[], key: (item: T) => string): T[] {
  const rank = new Map(order.map((k, i) => [k, i]));
  const known = items.filter((it) => rank.has(key(it)));
  known.sort((a, b) => rank.get(key(a))! - rank.get(key(b))!);
  return [...known, ...items.filter((it) => !rank.has(key(it)))];
}
