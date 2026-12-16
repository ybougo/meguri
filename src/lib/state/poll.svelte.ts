import { untrack } from "svelte";

/**
 * 画面に出ている間だけ、`ms` ごとに `check` を呼ぶ（裏に回っているものは取り直さない）。
 * 裏から出てきたときはすぐ呼ぶ。最初に出たときは呼ばない（中身は作ったときに読む）。
 * コンポーネントの初期化の中で呼ぶ
 */
export function pollWhileActive(active: () => boolean, check: () => void, ms: number) {
  let first = true;
  $effect(() => {
    if (!active()) return;
    if (!first) untrack(check);
    first = false;
    const timer = setInterval(check, ms);
    return () => clearInterval(timer);
  });
}

/**
 * 読み込み（取り直し）を 1 本ずつ動かす関数を返す。動いている間に呼ばれたら、終わった後にもう一度だけ動かす
 * （動いている分は呼ぶ前の古い状態を読んでいるかもしれないので、後から頼んだ分を捨てない）。
 * 返す Promise は、呼んだ後に始めた読み込みが終わったときに解決する。run の失敗は run の中で扱う
 */
export function coalesce(run: () => Promise<void>): () => Promise<void> {
  let waiting: (() => void)[] = [];
  let running = false;
  const drain = async () => {
    running = true;
    while (waiting.length > 0) {
      const batch = waiting;
      waiting = [];
      try {
        await run();
      } catch {
        // run の中で扱っている
      }
      for (const done of batch) done();
    }
    running = false;
  };
  return () =>
    new Promise<void>((resolve) => {
      waiting.push(resolve);
      if (!running) void drain();
    });
}
