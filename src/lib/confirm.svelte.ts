/**
 * アプリの中に出す確認ダイアログ。WebView の confirm() は見出しに「localhost」などと出て、見た目もアプリに合わないので使わない。
 * 画面には ConfirmDialog.svelte が 1 つだけ出す
 */

export interface ConfirmRequest {
  /** 本文。改行はそのまま出す */
  message: string;
  /** 進めるボタンの文言 */
  ok: string;
  /** 元に戻せない操作（ボタンを赤くし、最初のフォーカスはキャンセルに置く） */
  danger: boolean;
  resolve: (ok: boolean) => void;
}

let current = $state<ConfirmRequest | null>(null);

export function confirmRequest(): ConfirmRequest | null {
  return current;
}

/** 確認を出し、進めるなら true。前の確認が残っていれば、それはキャンセルにする */
export function askConfirm(message: string, opts: { ok?: string; danger?: boolean } = {}): Promise<boolean> {
  current?.resolve(false);
  return new Promise((resolve) => {
    current = { message, ok: opts.ok ?? "OK", danger: opts.danger ?? false, resolve };
  });
}

export function answerConfirm(ok: boolean) {
  const request = current;
  current = null;
  request?.resolve(ok);
}
