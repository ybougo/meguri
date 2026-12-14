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
