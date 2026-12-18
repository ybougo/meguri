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
  /** 入力欄の文字（名前を付けるときなど）。入力欄を出さないなら null */
  input: string | null;
  /** 入力欄を複数行にする（Enter は改行。Ctrl+Enter か OK で進める） */
  multiline: boolean;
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
    current = { message, ok: opts.ok ?? "OK", danger: opts.danger ?? false, input: null, multiline: false, resolve };
  });
}

/**
 * 入力欄つきの確認を出し、進めたら入力した文字（キャンセルなら null）。入力欄には initial を入れておくので、
 * そのまま進めることもできる
 */
export function askText(
  message: string,
  initial: string,
  opts: { ok?: string; multiline?: boolean } = {},
): Promise<string | null> {
  current?.resolve(false);
  return new Promise((resolve) => {
    let request: ConfirmRequest | null = null;
    current = {
      message,
      ok: opts.ok ?? "OK",
      danger: false,
      input: initial,
      multiline: opts.multiline ?? false,
      resolve: (ok) => resolve(ok ? (request?.input ?? "") : null),
    };
    // 入力欄が書き換えるのは $state の中のもの（proxy）なので、そちらを読む
    request = current;
  });
}

export function answerConfirm(ok: boolean) {
  const request = current;
  current = null;
  request?.resolve(ok);
}
