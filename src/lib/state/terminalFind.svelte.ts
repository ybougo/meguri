import type { FindOptions, FindResults } from "$lib/domain/find";
import { terminalFindTerm } from "$lib/domain/search";
import { findSeed } from "$lib/domain/terminalText";

/** 検索に使うクリップボードの操作（本物は ipc/clipboard） */
export interface FindClipboard {
  /** 変更番号（書かれるたびに増える）。分からないときは null */
  sequence: () => Promise<number | null>;
  readText: () => Promise<string | null>;
}

/**
 * 一致した所の色（#RRGGBB で書く）。ほかの一致は地に近い暗い黄、選んでいる一致は明るい黄の枠を付けて、
 * 文字（--ink-text）が読める濃さにする。概観の定規は出していないが、決まりで色を渡す
 */
const FIND_DECORATIONS = {
  matchBackground: "#4b3d16",
  matchOverviewRuler: "#f2c66d",
  activeMatchBackground: "#7a5a12",
  activeMatchBorder: "#ffdc8f",
  activeMatchColorOverviewRuler: "#ffdc8f",
};

interface SearcherOptions extends FindOptions {
  incremental: boolean;
  decorations: typeof FIND_DECORATIONS;
}

/** 出力を探すもの（xterm.js の SearchAddon） */
export interface Searcher {
  findNext(term: string, options: SearcherOptions): boolean;
  findPrevious(term: string, options: SearcherOptions): boolean;
  clearDecorations(): void;
}

/** クリップボードの変更番号と文字 */
interface ClipboardMark {
  seq: number | null;
  text: string | null;
}

/** Ctrl+F の後、この時間までに届いた OSC 52 は検索欄に入れる */
const LATE_SELECTION_MS = 1000;
/** Ctrl+F の後、クリップボードが変わるのを待つ時間（PowerShell で書くので、選んでから 1 秒ほどかかる） */
const CLIPBOARD_WAIT_MS = 3000;
const CLIPBOARD_POLL_MS = 200;

/** ターミナルの出力の検索（Ctrl+F）。中のプログラムが自分で選んだ範囲も、検索欄に入れられるよう覚えておく */
export class TerminalFind {
  /**
   * 検索のバー。開いていなければ null。seed は Ctrl+F を押したときに選んでいた文字（入力欄に入れる。空なら入力欄の
   * 文字を変えない）、late は Ctrl+F の後に届いた選択（その後に入力していなければ入れる）、focus は Ctrl+F のたびに
   * 増やす（入力欄に戻る）
   */
  finding = $state.raw<{ seed: string; late: string; focus: number } | null>(null);
  results = $state.raw<FindResults | null>(null);
  /** ターミナルを作ったら入れ、破棄したら null に戻す */
  searcher: Searcher | null = null;

  /**
   * 中のプログラムが OSC 52 でクリップボードに送った文字。Claude Code はマウスを自分で受け取り、ドラッグで選んだ範囲を
   * 自分で描いて OSC 52 で送るので、xterm.js の選択にはならない。その範囲を Ctrl+F で探せるように覚えておく。
   * 利用者が打ったりマウスを押したりしたら捨てる（選び直した・打った後に、前に選んだ文字を入れないように）。xterm.js が
   * 自分で返す応答（カーソル位置の問い合わせへの答えなど）も中のプログラムへの入力になるが、それでは捨てない。
   * クリップボードには書かない
   */
  private programSelection = "";
  /**
   * 中のプログラムがマウスを受け取っている間にターミナルを押したときの、クリップボード（変更番号と文字。読みに行った結果）。
   * Claude Code は WSL では、選んだ範囲を PowerShell の Set-Clipboard でクリップボードに直接書き、OSC 52 は届かない。
   * Ctrl+F のときにクリップボードが書かれていれば、押した後に選んだ（コピーした）文字として検索欄に入れる。書かれたかは
   * 変更番号で見る（同じ文字を選び直しても分かる）。番号が分からないときは文字で比べる
   */
  private clipboardBefore: Promise<ClipboardMark> | null = null;
  /** Ctrl+F を押した時刻 */
  private openedAt = 0;
  /** Ctrl+F のたびに増やす番号（検索を閉じても戻さない。閉じた検索のクリップボードの読み取りを、次の検索に入れないように） */
  private seq = 0;
  /** 前に探したときの条件（大文字と小文字の区別・単語単位・正規表現） */
  private lastOptions = "";

  constructor(private readonly clipboard: FindClipboard) {}

  /** 検索を開く（開いていれば入力欄に戻る）。selection は xterm.js の選択で、なければ中のプログラムが選んだ文字を使う */
  open(selection: string) {
    const selected = selection || this.programSelection;
    const focus = ++this.seq;
    this.finding = { seed: findSeed(selected), late: "", focus };
    this.openedAt = Date.now();
    if (!selected && this.clipboardBefore) void this.watchClipboard(this.clipboardBefore, focus);
  }

  /** 検索を閉じ、印を消す */
  close() {
    this.finding = null;
    this.results = null;
    this.clearMarks();
  }

  find(text: string, options: FindOptions, backward: boolean, incremental: boolean) {
    const searcher = this.searcher;
    if (!searcher) return;
    if (!text) {
      this.clearMarks();
      this.results = null;
      return;
    }
    // SearchAddon は、前の条件と比べる前に今の条件で上書きするので、同じ語で条件だけを変えると印と数を付け直さない。
    // 条件が変わったら印を消してから探す
    const optionsKey = JSON.stringify(options);
    if (optionsKey !== this.lastOptions) searcher.clearDecorations();
    this.lastOptions = optionsKey;
    const { term, regex, wholeWord } = terminalFindTerm(text, options.wholeWord, options.regex);
    const opts = {
      caseSensitive: options.caseSensitive,
      regex,
      wholeWord,
      incremental,
      decorations: FIND_DECORATIONS,
    };
    try {
      if (backward) searcher.findPrevious(term, opts);
      else searcher.findNext(term, opts);
    } catch {
      // 打っている途中の正規表現は作れないことがある。結果なしとして扱う
      searcher.clearDecorations();
      this.results = { index: -1, count: 0, more: false };
    }
  }

  /** SearchAddon が数え直した。印を付ける数の上限を超えると、選んでいる一致（index）は -1 になる */
  showResults(index: number, count: number) {
    if (this.finding) this.results = { index, count, more: index < 0 && count > 0 };
  }

  /** 中のプログラムが OSC 52 で選んだ文字を送ってきた。Ctrl+F の直後なら、まだ入力していない検索欄に入れる */
  receiveSelection(text: string) {
    this.programSelection = text;
    if (this.finding && text && Date.now() - this.openedAt < LATE_SELECTION_MS) {
      this.finding = { ...this.finding, late: findSeed(text) };
    }
  }

  /** 中のプログラムに入力を送った。copying（Ctrl+C）はプログラムにコピーさせるキーなので、クリップボードと比べる元は残す */
  typed(copying = false) {
    this.programSelection = "";
    if (!copying) this.clipboardBefore = null;
  }

  /** ターミナルを押した。captured は、中のプログラムがその操作を受け取るか（選んだ範囲を自分でクリップボードに書く） */
  mouseDown(captured: boolean) {
    this.programSelection = "";
    this.clipboardBefore = captured ? this.clipboardMark() : null;
  }

  /** この後に書かれたクリップボードを、このターミナルでの選択として扱わない（ほかのウィンドウに移ったとき・破棄するとき） */
  forgetClipboard() {
    this.clipboardBefore = null;
  }

  private clearMarks() {
    this.lastOptions = "";
    this.searcher?.clearDecorations();
  }

  private readText(): Promise<string | null> {
    return this.clipboard.readText().catch(() => null);
  }

  private async clipboardMark(): Promise<ClipboardMark> {
    const seq = await this.clipboard.sequence();
    // 番号が分かれば文字は読まない（比べるのは番号だけ）
    return { seq, text: seq === null ? await this.readText() : null };
  }

  /**
   * クリップボードが before の後に書かれたら（中のプログラムが選んだ範囲を書いたら）、その 1 行を検索欄に入れる
   * （Ctrl+F の後に打っていなければ入れ替える）。書くのが遅れることがあるので、しばらく見に行く。閉じた・Ctrl+F を
   * 押し直したらやめる
   */
  private async watchClipboard(before: Promise<ClipboardMark>, focus: number) {
    const until = this.openedAt + CLIPBOARD_WAIT_MS;
    const current = () => this.finding?.focus === focus && this.clipboardBefore === before && Date.now() < until;
    const old = await before;
    while (current()) {
      const seq = await this.clipboard.sequence();
      if (!current()) return;
      if (old.seq === null || (seq !== null && seq !== old.seq)) {
        const now = await this.readText();
        if (!current() || !this.finding) return;
        if (now && (old.seq !== null || now !== old.text)) {
          const late = findSeed(now);
          if (late) this.finding = { ...this.finding, late };
          return;
        }
      }
      await new Promise((r) => setTimeout(r, CLIPBOARD_POLL_MS));
    }
  }
}
