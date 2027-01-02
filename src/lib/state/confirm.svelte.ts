/**
 * アプリの中に出す確認ダイアログ。WebView の confirm() は見出しに「localhost」などと出て、見た目もアプリに合わないので使わない。
 * 画面には ConfirmDialog.svelte が 1 つだけ出す
 */

export interface ConfirmRequest {
  /** 本文。改行はそのまま出す */
  message: string;
  /** 進めるボタンの文言 */
  ok: string;
  /** キャンセルと進めるボタンの間に出す、もう 1 つの答え（元に戻せない操作）。なければ null */
  alt: string | null;
  /** 元に戻せない操作（ボタンを赤くし、最初のフォーカスはキャンセルに置く） */
  danger: boolean;
  /** 入力欄の文字（名前を付けるときなど）。入力欄を出さないなら null */
  input: string | null;
  /** 入力欄を複数行にする（Enter は改行。Ctrl+Enter か OK で進める） */
  multiline: boolean;
  /** 入力欄の上に出す名前（本文とは別のものを書かせるとき）。なければ本文を入力欄の名前にする */
  inputLabel: string | null;
  /** 入力欄が空のときに出す例 */
  placeholder: string;
  /** 進めるボタンを押せるようになるのを待っている（確認の前に調べることがあるとき。調べ終わるまで進められない） */
  waiting: boolean;
  /** 本文の下に一覧で出すもの（破棄するファイルなど。等幅の枠に並べる）。空なら出さない */
  details: string[];
  /** 本文の下に箇条書きで出すこと（消えるもの・止まるものなど）。空なら出さない */
  points: string[];
  /** 選ばせるもの（頼む CLI など。label は欄の名前、value は選んでいるもの、labels は値と違う名前で出すもの）。選ばせないなら null */
  choices: { label: string; options: string[]; value: string; labels?: Record<string, string> } | null;
  /** alt は、もう 1 つの答えを選んだとき（ok は false） */
  resolve: (ok: boolean, alt?: boolean) => void;
}

let current = $state<ConfirmRequest | null>(null);

export function confirmRequest(): ConfirmRequest | null {
  return current;
}

/**
 * 確認を出し、進めるなら true。前の確認が残っていれば、それはキャンセルにする。ready を渡すと、それが終わるまで進める
 * ボタンを押せない（確認したときの状態を、確認を出している間に調べるとき。調べ終わる前に進めると、進めた後の変化まで
 * 確認したものとして扱ってしまうため）。ready が失敗したら、この確認を閉じる（キャンセル）
 */
export function askConfirm(
  message: string,
  opts: { ok?: string; danger?: boolean; details?: string[]; points?: string[]; ready?: Promise<unknown> } = {},
): Promise<boolean> {
  current?.resolve(false);
  return new Promise((resolve) => {
    const request: ConfirmRequest = {
      message,
      ok: opts.ok ?? "OK",
      alt: null,
      danger: opts.danger ?? false,
      input: null,
      multiline: false,
      inputLabel: null,
      placeholder: "",
      waiting: opts.ready !== undefined,
      details: opts.details ?? [],
      points: opts.points ?? [],
      choices: null,
      resolve,
    };
    current = request;
    // 閉じる・押せるようにするのは、この確認がまだ出ているときだけ（後から出したほかの確認に触らない）
    opts.ready?.then(
      () => {
        if (current?.resolve === resolve) current.waiting = false;
      },
      () => {
        if (current?.resolve !== resolve) return;
        current = null;
        resolve(false);
      },
    );
  });
}

/**
 * 2 つの進め方から選ばせる確認を出し、選んだもの（キャンセルなら null）。ok は安全なほう（最初のフォーカスを置く）、alt は
 * 元に戻せないほう（赤くする）
 */
export function askEither(
  message: string,
  opts: { ok: string; alt: string; points?: string[] },
): Promise<"ok" | "alt" | null> {
  current?.resolve(false);
  return new Promise((resolve) => {
    current = {
      message,
      ok: opts.ok,
      alt: opts.alt,
      danger: false,
      input: null,
      multiline: false,
      inputLabel: null,
      placeholder: "",
      waiting: false,
      details: [],
      points: opts.points ?? [],
      choices: null,
      resolve: (ok, alt) => resolve(ok ? "ok" : alt ? "alt" : null),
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
      alt: null,
      danger: opts.danger ?? false,
      input: null,
      multiline: false,
      inputLabel: null,
      placeholder: "",
      waiting: false,
      details: [],
      points: [],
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
      alt: null,
      danger: false,
      input: initial,
      multiline: opts.multiline ?? false,
      inputLabel: null,
      placeholder: "",
      waiting: false,
      details: [],
      points: [],
      choices: null,
      resolve: (ok) => resolve(ok ? (request?.input ?? "") : null),
    };
    // 入力欄が書き換えるのは $state の中のもの（proxy）なので、そちらを読む
    request = current;
  });
}

/**
 * 選択肢と入力欄のついた確認を出し、進めたら選んだものと入力した文字（キャンセルなら null）。入力欄は複数行で、
 * initial を入れておく
 */
export function askChoiceText<T extends string>(
  message: string,
  choices: { label: string; options: readonly T[]; initial: T; labels?: Record<string, string> },
  text: { label: string; initial: string; placeholder?: string },
  opts: { ok?: string } = {},
): Promise<{ choice: T; text: string } | null> {
  current?.resolve(false);
  return new Promise((resolve) => {
    let request: ConfirmRequest | null = null;
    current = {
      message,
      ok: opts.ok ?? "OK",
      alt: null,
      danger: false,
      input: text.initial,
      multiline: true,
      inputLabel: text.label,
      placeholder: text.placeholder ?? "",
      waiting: false,
      details: [],
      points: [],
      choices: { label: choices.label, options: [...choices.options], value: choices.initial, labels: choices.labels },
      resolve: (ok) => {
        const value = request?.choices?.value;
        const choice = choices.options.find((o) => o === value);
        resolve(ok && choice !== undefined ? { choice, text: request?.input ?? "" } : null);
      },
    };
    // 選び直す・書き換えるのは $state の中のもの（proxy）なので、そちらを読む
    request = current;
  });
}

export function answerConfirm(ok: boolean, alt = false) {
  const request = current;
  // 調べ終わるまでは進められない（キャンセルはできる）
  if (ok && request?.waiting) return;
  current = null;
  request?.resolve(ok, alt);
}
