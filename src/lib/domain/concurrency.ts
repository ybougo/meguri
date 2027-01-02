/** items を同時に limit 個までにして f に通し、順番どおりの結果を返す（1 つでも失敗したら失敗） */
export async function mapLimit<T, R>(items: readonly T[], limit: number, f: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await f(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * 同時に limit 個までしか動かさないようにする関数を作る。空きがなければ、頼まれた順に空くのを待つ
 * （{@link mapLimit} と違い、別々に頼まれたものを合わせて数える）
 */
export function limiter(limit: number): <R>(f: () => Promise<R>) => Promise<R> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (f) => {
    // 空きは、終わったものから待っているものへ直接渡す（その間に頼まれたものが割り込んで、上限を超えないように）
    if (running >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    else running += 1;
    try {
      return await f();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
}
