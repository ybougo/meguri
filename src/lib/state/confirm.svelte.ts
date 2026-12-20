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
  /** 選ばせるもの（頼む CLI など。label は欄の名前、value は選んでいるもの）。選ばせないなら null */
  choices: { label: string; options: string[]; value: string } | null;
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
    current = {
      message,
      ok: opts.ok ?? "OK",
      danger: opts.danger ?? false,
      input: null,
      multiline: false,
      choices: null,
      resolve,
    };
  });
}

/** 選択肢つきの確認を出し、進めたら選んだもの（キャンセルなら null）。最初は initial を選んでおく */
export function askChoice<T extends string>(
  message: string,
  choices: { label: string; options: readonly T[]; initial: T },
  opts: { ok?: string; danger?: boolean } = {},
): Promise<T | null> {
  current?.resolve(false);
  return new Promise((resolve) => {
    let request: ConfirmRequest | null = null;
    current = {
      message,
      ok: opts.ok ?? "OK",
      danger: opts.danger ?? false,
      input: null,
      multiline: false,
      choices: { label: choices.label, options: [...choices.options], value: choices.initial },
      resolve: (ok) => {
        const value = request?.choices?.value;
        resolve(ok ? (choices.options.find((o) => o === value) ?? null) : null);
      },
    };
    // 選び直すのは $state の中のもの（proxy）なので、そちらを読む
    request = current;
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
      choices: null,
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
