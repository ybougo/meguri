<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import { FitAddon } from "@xterm/addon-fit";
  import { SearchAddon } from "@xterm/addon-search";
  import { WebLinksAddon } from "@xterm/addon-web-links";
  import { WebglAddon } from "@xterm/addon-webgl";
  import { Terminal, type IDecoration, type IMarker } from "@xterm/xterm";
  import "@xterm/xterm/css/xterm.css";
  import { onMount, untrack } from "svelte";
  import { parseReport, StatusRecords, type AgentStatus } from "$lib/domain/agentStatus";
  import { clipboardSequence, readText, writeText } from "$lib/ipc/clipboard";
  import { openPty, type PtyHandle } from "$lib/ipc/pty";
  import { matchShortcut } from "$lib/domain/shortcuts";
  import { terminalFindTerm } from "$lib/domain/search";
  import { decodeOsc52 } from "$lib/domain/osc52";
  import { OutputThrottle } from "$lib/domain/outputThrottle";
  import { findSeed, urlAtOffset } from "$lib/domain/terminalText";
  import FindBar from "$lib/components/common/FindBar.svelte";
  import type { FindOptions, FindResults } from "$lib/domain/find";

  interface Props {
    cwd: string;
    distro?: string | null;
    /** 画面に出ているか。裏に回っている間もシェルは動き続ける */
    active: boolean;
    /** フォーカスしている区画で出ているか（キー入力を受ける） */
    focused: boolean;
    /** 同じタブからもキー入力を戻せるよう、対応待ちに移るたびに更新される */
    focusRequest: number;
    /** 入力欄に貼る文。貼ったら onpasted を呼ぶ */
    pasteRequest?: { id: number; text: string } | null;
    onpasted?: () => void;
    ontitle?: (title: string) => void;
    /**
     * 出力があった（1 秒に 1 回まで。表に出ているかが変わったときは間を置かずに呼ぶ）。at は最後の出力を受け取った時刻、
     * hidden は前に呼んでから見えていない間に出力があったか
     */
    onoutput?: (at: number, hidden: boolean) => void;
    /** ターミナルの中のリンク（OSC 8）をクリックした。アプリの中では開かない */
    onlink?: (uri: string) => void;
    /** リンク（OSC 8 と、画面に出た URL）を Ctrl+クリックした。既定のブラウザで開く */
    onopenurl?: (uri: string) => void;
    /** 中のプログラムが知らせた状態（OSC 7501）が変わった */
    onstatus?: (status: AgentStatus | null) => void;
    onexit?: (code: number | null) => void;
    /** シェルを開いた。distro はシェルを動かしているディストリビューション（分からなければ null） */
    onopen?: (distro: string | null) => void;
    /** 表から外れた（裏に回った・ほかのタブを出した） */
    onhide?: () => void;
    /** 「前回の会話を続ける」に出す CLI の名前。出さなければ null */
    resumeLabel?: string | null;
    onresume?: () => void;
    ondismissresume?: () => void;
    /** シェルに打ち込んで実行するコマンド。実行したら onran を呼ぶ */
    runRequest?: { id: number; text: string } | null;
    onran?: () => void;
    /** プロンプトを出す前にシェルが実行するコマンド（起動プリセット・エージェントへの依頼） */
    startupCommand?: string | null;
  }
  let {
    cwd,
    distro = null,
    active,
    focused,
    focusRequest,
    pasteRequest = null,
    onpasted,
    ontitle,
    onoutput,
    onlink,
    onopenurl,
    onstatus,
    onexit,
    onopen,
    onhide,
    resumeLabel = null,
    onresume,
    ondismissresume,
    runRequest = null,
    onran,
    startupCommand = null,
  }: Props = $props();

  /**
   * 真っ黒・真っ白を避けた、青みのある濃いグレーの地の配色（背景は app.css の --term-bg、文字は --ink-text と合わせる）。
   * カーソルは差し色の水色にする。16 色は明るく澄んだ色にそろえる（xterm.js の既定は原色に近く、地から浮くため）。
   * 地とのコントラスト比は、明るい黒（薄い文字に使われる）が 3.5 程度、ほかは 6 以上になる
   */
  const THEME = {
    background: "#161a20",
    foreground: "#dfe6ee",
    cursor: "#7fdcf5",
    cursorAccent: "#161a20",
    selectionBackground: "#28465e",
    black: "#262c35",
    red: "#ff7b8a",
    green: "#6fdc9f",
    yellow: "#f2c66d",
    blue: "#6cb6ff",
    magenta: "#d59cf5",
    cyan: "#4cd6e8",
    white: "#cfd8e3",
    brightBlack: "#6b7685",
    brightRed: "#ff9eaa",
    brightGreen: "#94ebbb",
    brightYellow: "#ffdc8f",
    brightBlue: "#96cbff",
    brightMagenta: "#e6bdfb",
    brightCyan: "#7fe6f2",
    brightWhite: "#f4f8fc",
  };

  let host: HTMLDivElement;
  /** ターミナルと出力の検索のバーを包む要素 */
  let box: HTMLDivElement;

  /** リンクにマウスを乗せたら行き先を出す（OSC 8 は見えている文字と行き先が違うことがある） */
  function showLink(uri: string) {
    host.title = tr("{0}\nCtrl+クリック（Alt+クリック）でブラウザで開く", uri);
  }

  /** 出力の知らせ（onoutput）を間引く間隔 */
  const OUTPUT_INTERVAL_MS = 1000;

  /** 出力の知らせ（間引く。受け取った時点の時刻と、見えていない間の出力かを渡す） */
  const outputs = new OutputThrottle(OUTPUT_INTERVAL_MS, (at, hidden) => onoutput?.(at, hidden));
  // 表に出ているかが変わったら、待っている知らせをすぐ出し、次の出力もすぐ知らせる
  $effect(() => {
    if (!active) untrack(() => onhide?.());
    outputs.reset();
  });
  $effect(() => () => outputs.dispose());

  /** 押しただけでは中のプログラムに何も送らないキー */
  const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock"]);

  /**
   * マウスの位置にある URL（画面に出ている文字から探す）。折り返した行はつなげ、2 マスを使う文字（日本語など）が
   * あってもマスと文字の位置がずれないように、マスごとに文字を読む
   */
  function urlAt(t: Terminal, e: MouseEvent): string | null {
    const screen = host.querySelector(".xterm-screen");
    if (!screen) return null;
    const rect = screen.getBoundingClientRect();
    const col = Math.floor(((e.clientX - rect.left) / rect.width) * t.cols);
    const row = Math.floor(((e.clientY - rect.top) / rect.height) * t.rows);
    if (col < 0 || col >= t.cols || row < 0 || row >= t.rows) return null;
    const buf = t.buffer.active;
    const y = buf.viewportY + row;
    let start = y;
    while (start > 0 && buf.getLine(start)?.isWrapped) start--;
    let text = "";
    let at = -1;
    for (let i = start; ; i++) {
      const line = buf.getLine(i);
      if (!line || (i > start && !line.isWrapped)) break;
      for (let x = 0; x < t.cols; x++) {
        const cell = line.getCell(x);
        if (!cell) break;
        if (i === y && x === col) at = text.length;
        if (cell.getWidth() === 0) continue;
        text += cell.getChars() || " ";
      }
    }
    return at < 0 ? null : urlAtOffset(text, at);
  }
  function hideLink() {
    host.title = "";
  }
  let term = $state.raw<Terminal | null>(null);
  let fit: FitAddon | null = null;
  let searcher: SearchAddon | null = null;

  /**
   * 出力の検索（Ctrl+F）。開いていなければ null。seed は Ctrl+F を押したときに選んでいた文字（入力欄に入れる。
   * 空なら入力欄の文字を変えない）、late は Ctrl+F の後に届いた選択（その後に入力していなければ入れる）、focus は Ctrl+F の
   * たびに増やす（入力欄に戻る）
   */
  let finding = $state<{ seed: string; late: string; focus: number } | null>(null);
  /**
   * 中のプログラムが OSC 52 でクリップボードに送った文字。Claude Code はマウスを自分で受け取り、ドラッグで選んだ範囲を
   * 自分で描いて OSC 52 で送るので、xterm.js の選択にはならない。その範囲を Ctrl+F で探せるように覚えておく。
   * 利用者が打ったりマウスを押したりしたら捨てる（選び直した・打った後に、前に選んだ文字を入れないように）。xterm.js が
   * 自分で返す応答（カーソル位置の問い合わせへの答えなど）も中のプログラムへの入力になるが、それでは捨てない。
   * クリップボードには書かない
   */
  let programSelection = "";
  /** Ctrl+F で検索を開いた時刻。直後に届いた OSC 52 は、検索欄が空なら入れる（押したときにまだ届いていなかった分） */
  let findOpenedAt = 0;
  /** Ctrl+F の後、この時間までに届いた OSC 52 は検索欄に入れる */
  const LATE_SELECTION_MS = 1000;
  /**
   * 中のプログラムがマウスを受け取っている間にターミナルを押したときの、クリップボード（変更番号と文字。読みに行った結果）。
   * Claude Code は WSL では、選んだ範囲を PowerShell の Set-Clipboard でクリップボードに直接書き、OSC 52 は届かない。
   * Ctrl+F のときにクリップボードが書かれていれば、押した後に選んだ（コピーした）文字として検索欄に入れる。書かれたかは
   * 変更番号で見る（同じ文字を選び直しても分かる）。番号が分からないときは文字で比べる。
   * 打ったら捨てる（Ctrl+C は除く。選んでから Ctrl+C でコピーするプログラムもあるため）
   */
  let clipboardBefore: Promise<ClipboardMark> | null = null;
  /** Ctrl+F のたびに増やす番号（検索を閉じても戻さない。閉じた検索のクリップボードの読み取りを、次の検索に入れないように） */
  let findSeq = 0;
  /** Ctrl+F の後、クリップボードが変わるのを待つ時間（PowerShell で書くので、選んでから 1 秒ほどかかる） */
  const CLIPBOARD_WAIT_MS = 3000;
  let findResults = $state<FindResults | null>(null);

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

  /**
   * 出力の検索を開く（開いていれば入力欄に戻る）。ターミナルで 1 行を選んでいれば（xterm.js の選択か、中のプログラムが
   * 選んで OSC 52 で送った文字）、それを入力欄に入れる（開いているときも入れ替える）
   */
  function openFind(t: Terminal) {
    const selected = t.getSelection() || programSelection;
    const focus = ++findSeq;
    finding = { seed: findSeed(selected), late: "", focus };
    findOpenedAt = Date.now();
    if (!selected && clipboardBefore) void watchClipboard(clipboardBefore, focus);
  }

  /** クリップボードの変更番号と文字 */
  interface ClipboardMark {
    seq: number | null;
    text: string | null;
  }

  async function clipboardMark(): Promise<ClipboardMark> {
    const seq = await clipboardSequence();
    // 番号が分かれば文字は読まない（比べるのは番号だけ）
    return { seq, text: seq === null ? await readText().catch(() => null) : null };
  }

  /**
   * クリップボードが before の後に書かれたら（中のプログラムが選んだ範囲を書いたら）、その 1 行を検索欄に入れる
   * （Ctrl+F の後に打っていなければ入れ替える）。書くのが遅れることがあるので、しばらく見に行く。閉じた・Ctrl+F を
   * 押し直したらやめる
   */
  async function watchClipboard(before: Promise<ClipboardMark>, focus: number) {
    const until = findOpenedAt + CLIPBOARD_WAIT_MS;
    const old = await before;
    while (finding?.focus === focus && clipboardBefore === before && Date.now() < until) {
      const seq = await clipboardSequence();
      if (finding?.focus !== focus || clipboardBefore !== before || Date.now() >= until) return;
      if (old.seq === null || (seq !== null && seq !== old.seq)) {
        const now = await readText().catch(() => null);
        if (finding?.focus !== focus || clipboardBefore !== before || Date.now() >= until) return;
        if (now && (old.seq !== null || now !== old.text)) {
          const late = findSeed(now);
          if (late) finding = { ...finding, late };
          return;
        }
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  /** 中のプログラムが OSC 52 で選んだ文字を送ってきた。Ctrl+F の直後なら、まだ入力していない検索欄に入れる */
  function receiveProgramSelection(text: string) {
    programSelection = text;
    if (finding && text && Date.now() - findOpenedAt < LATE_SELECTION_MS) {
      finding = { ...finding, late: findSeed(text) };
    }
  }

  /** 前に探したときの条件（大文字と小文字の区別・単語単位・正規表現） */
  let lastFindOptions = "";

  function find(text: string, options: FindOptions, backward: boolean, incremental: boolean) {
    if (!searcher) return;
    if (!text) {
      searcher.clearDecorations();
      lastFindOptions = "";
      findResults = null;
      return;
    }
    // SearchAddon は、前の条件と比べる前に今の条件で上書きするので、同じ語で条件だけを変えると印と数を付け直さない。
    // 条件が変わったら印を消してから探す
    const optionsKey = JSON.stringify(options);
    if (optionsKey !== lastFindOptions) searcher.clearDecorations();
    lastFindOptions = optionsKey;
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
      findResults = { index: -1, count: 0, more: false };
    }
  }

  /** 出力の検索を閉じ、印を消してターミナルにキー入力を戻す */
  function closeFind() {
    finding = null;
    lastFindOptions = "";
    findResults = null;
    searcher?.clearDecorations();
    term?.focus();
  }
  let webgl: WebglAddon | null = null;
  const records = new StatusRecords();
  const emitStatus = () => onstatus?.(records.summary());

  /**
   * 表示中のターミナルだけ WebGL で描く。罫線を xterm.js が線として描き（customGlyphs）、文字を 1 マスずつ置くので、
   * 予備フォントの記号の幅で行がずれない。WebGL のコンテキストは同時に持てる数に上限があるため、裏に回ったら外す。
   * 使えないときは DOM 描画のまま動かす
   */
  function enableWebgl(t: Terminal) {
    if (webgl) return;
    try {
      const addon = new WebglAddon();
      addon.onContextLoss(() => {
        if (webgl === addon) webgl = null;
        addon.dispose();
      });
      t.loadAddon(addon);
      webgl = addon;
    } catch {
      webgl = null;
    }
  }

  function disableWebgl() {
    const addon = webgl;
    webgl = null;
    try {
      addon?.dispose();
    } catch {
      // ターミナルを先に破棄した場合など。描画を止められれば十分なので無視する
    }
  }

  /** 表示されているときだけ大きさを合わせる（display: none の間は大きさが 0 になる） */
  function refit() {
    if (fit && host.offsetParent !== null) fit.fit();
  }

  onMount(() => {
    const t = new Terminal({
      fontFamily: '"Cascadia Mono", "BIZ UDGothic", Consolas, monospace',
      fontSize: 14,
      scrollback: 10_000,
      cursorBlink: false,
      theme: THEME,
      // 隣のマスにはみ出す記号（予備フォントの ● など）を 1 マスに縮める
      rescaleOverlappingGlyphs: true,
      // 出力の検索（SearchAddon）が一致した所に印を付けるのに使う（registerDecoration は proposed API）
      allowProposedApi: true,
      // リンク（OSC 8）は、既定ではアプリの中に新しいウィンドウを開いてしまう。Ctrl+クリックなら既定のブラウザで開き、
      // ただのクリックなら知らせるだけにする（コピーする）
      linkHandler: {
        activate: (e, uri) => (e.ctrlKey ? onopenurl?.(uri) : onlink?.(uri)),
        hover: (_e, uri) => showLink(uri),
        leave: hideLink,
      },
    });
    // 画面に出たただの URL も、Ctrl+クリックで既定のブラウザで開く
    t.loadAddon(
      new WebLinksAddon((e, uri) => e.ctrlKey && onopenurl?.(uri), {
        hover: (_e, uri) => showLink(uri),
        leave: hideLink,
      }),
    );
    fit = new FitAddon();
    t.loadAddon(fit);
    const search = new SearchAddon();
    t.loadAddon(search);
    searcher = search;
    const onFindResults = search.onDidChangeResults(({ resultIndex, resultCount }) => {
      // 印を付ける数の上限を超えると、選んでいる一致は -1 になる
      if (finding) findResults = { index: resultIndex, count: resultCount, more: resultIndex < 0 && resultCount > 0 };
    });

    let pty: PtyHandle | null = null;
    let disposed = false;

    let exited = false;
    /**
     * PTY の ID が届く前の入力。ConPTY は起動直後にカーソル位置を問い合わせ（ESC[6n）、答えが返るまで何も出さない。
     * 出力は ID より先に届くことがあるので、xterm.js の答えを捨てずにためておき、ID が届いたら送る
     */
    let early = "";

    function copySelection() {
      const text = t.getSelection();
      if (text) void writeText(text);
      t.clearSelection();
    }

    /** クリップボードの文字を貼り付ける。文字がない（画像など）ときは Ctrl+V をそのまま送り、アプリに任せる */
    async function paste() {
      const text = await readText();
      if (text) t.paste(text);
      else if (pty) pty.write("\x16");
    }

    // キー操作（Windows Terminal に合わせる）:
    // - アプリのキー操作はシェルに送らず、ウィンドウの keydown で処理させる
    // - Ctrl+C は選択があればコピー、なければ ^C（割り込み）。Ctrl+Shift+C はコピー
    // - Ctrl+V / Ctrl+Shift+V は貼り付け
    // - Ctrl+F は出力の検索（VS Code のターミナルと同じ。シェルの forward-char には届かなくなる。→ で代わりになる）
    t.attachCustomKeyEventHandler((e) => {
      if (matchShortcut(e) !== null) return false;
      if (e.type === "keydown" && e.ctrlKey && !e.altKey && !e.metaKey) {
        const key = e.key.toLowerCase();
        if (key === "f" && !e.shiftKey) {
          e.preventDefault();
          openFind(t);
          return false;
        }
        if (key === "c" && (e.shiftKey || t.hasSelection())) {
          e.preventDefault();
          copySelection();
          return false;
        }
        if (key === "v") {
          e.preventDefault();
          programSelection = "";
          clipboardBefore = null;
          void paste();
          return false;
        }
      }
      // 中のプログラムに送るキーを打ったら、前に選んだ文字は捨てる（Ctrl などを押しただけでは捨てない。Ctrl+F の前に届く）。
      // Ctrl+C（選んでいないとき）はプログラムにコピーさせるキーなので、クリップボードと比べる元は残す
      if (e.type === "keydown" && !MODIFIER_KEYS.has(e.key)) {
        programSelection = "";
        if (!(e.ctrlKey && e.key.toLowerCase() === "c")) clipboardBefore = null;
      }
      return true;
    });
    t.open(host);
    refit();
    term = t;

    // 右クリック: 選択があればコピー、なければ貼り付け（Windows Terminal と同じ）
    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      if (t.hasSelection()) copySelection();
      else void paste();
    };
    host.addEventListener("contextmenu", onContextMenu);

    // URL を Ctrl+クリック・Alt+クリックしたら、中のプログラムに渡さずにブラウザで開く。中のプログラムがマウスの操作を
    // 受け取っていると（Claude Code など）、クリックはそちらに届き、WSL ではブラウザを開けずに終わるため
    let swallowUp = false;
    const onLinkDown = (e: MouseEvent) => {
      if (e.button !== 0 || !(e.ctrlKey || e.altKey) || e.shiftKey) return;
      const url = urlAt(t, e);
      if (!url) return;
      e.preventDefault();
      e.stopPropagation();
      swallowUp = true;
      onopenurl?.(url);
    };
    const onLinkUp = (e: MouseEvent) => {
      if (!swallowUp) return;
      swallowUp = false;
      e.preventDefault();
      e.stopPropagation();
    };
    host.addEventListener("mousedown", onLinkDown, true);
    // マウスを押したら（選び直す・ほかの所を押す）、前に中のプログラムが選んだ文字は捨てる。中のプログラムがマウスを
    // 受け取っているとき（選んだ範囲をプログラムが自分でクリップボードに書く）は、その前のクリップボードを覚えておく
    const forgetSelection = (e: MouseEvent) => {
      programSelection = "";
      clipboardBefore = e.button === 0 && t.modes.mouseTrackingMode !== "none" ? clipboardMark() : null;
    };
    host.addEventListener("mousedown", forgetSelection, true);
    host.addEventListener("mouseup", onLinkUp, true);

    openPty(
      { distro, cwd, cols: t.cols, rows: t.rows, startupCommand },
      (data) => {
        outputs.record(active);
        // 受け取ったときに裏にあったかを、書き込みごとに解析の順で覚える（改行がどちらで受け取ったものかを分けるため）。
        // 裏で受け取った分を解析し終えたら、表に戻ったときの「ここまで見た」の線の判定を終える
        pendingWrites.push(!active);
        t.write(data, () => {
          pendingWrites.shift();
          if (!pendingWrites.includes(true)) drawSeen();
        });
      },
      (code) => {
        t.write(tr("\r\n\u001b[2m[シェルが終了しました（終了コード {0}）]\u001b[0m\r\n", code ?? tr("不明")));
        pty = null;
        exited = true;
        if (records.dropTransient()) emitStatus();
        onexit?.(code);
      },
    )
      .then((handle) => {
        if (disposed) {
          handle.kill();
          return;
        }
        onopen?.(handle.distro);
        if (exited) return;
        pty = handle;
        if (early) handle.write(early);
        early = "";
        // 起動を待つ間にウィンドウの大きさが変わっていたら合わせる
        handle.resize(t.cols, t.rows);
      })
      .catch((e) => {
        t.write(tr("\u001b[31mシェルを起動できません: {0}\u001b[0m\r\n", e));
        // 終わったものとして扱う（指示の送り先の候補から外し、貼り付けを受け付けないように）
        if (disposed || exited) return;
        exited = true;
        if (records.dropTransient()) emitStatus();
        onexit?.(null);
      });

    const onData = t.onData((data) => {
      if (pty) pty.write(data);
      else if (!exited) early += data;
    });
    const onResize = t.onResize(({ cols, rows }) => pty?.resize(cols, rows));
    const onTitle = t.onTitleChange((title) => ontitle?.(title));
    // OSC 7501: 問い合わせには対応していると答え、報告は記録する。表示中なら終わった知らせはすぐ見たことにする
    const onProgramStatus = t.parser.registerOscHandler(7501, (data) => {
      if (data.trim() === "?") {
        t.input("\x1b]7501;?\x1b\\", false);
        return true;
      }
      const report = parseReport(data);
      if (report) {
        records.apply(report);
        // 終わった知らせは、フォーカスしている区画で出ていて、Meguri を見ていれば見たことにする（ほかの区画では印を残す）。
        // 見ていない（ほかのウィンドウにいる）ときは残して、知らせる（タスクバーの点滅と音）
        if (focused && document.hasFocus()) records.markSeen();
        emitStatus();
      }
      return true;
    });
    // OSC 52（クリップボードへの書き込み）。中のプログラムが選んだ範囲を Ctrl+F で探せるよう覚えるだけで、ほかの処理にも渡す
    const onClipboard = t.parser.registerOscHandler(52, (data) => {
      receiveProgramSelection(decodeOsc52(data) ?? "");
      return false;
    });
    // OSC 133;A（シェルのプロンプトの始まり）。シェルが送る場合だけ。ほかの処理にも渡す
    // 「ここまで見た」の線が画面より上に出ていったら、そこへ移るボタンを出す
    const onSeenScroll = t.onScroll(updateSeenAbove);
    // 裏で受け取った出力の改行を数える（解析は表に戻った後になることもある）
    const onSeenLineFeed = t.onLineFeed(() => {
      // 解析している書き込みが裏で受け取ったもので、通常の画面のときだけ数える（代替画面の改行は、通常の画面を進めない）
      if (pendingWrites[0] && t.buffer.active.type === "normal") hiddenLineFeeds += 1;
    });
    const onSeenWrite = t.onWriteParsed(updateSeenAbove);
    const onSeenBuffer = t.buffer.onBufferChange(() => {
      drawSeen();
      updateSeenAbove();
    });
    const onPrompt = t.parser.registerOscHandler(133, (data) => {
      if (data.startsWith("A") && records.dropTransient()) emitStatus();
      return false;
    });
    const observer = new ResizeObserver(refit);
    observer.observe(host);

    return () => {
      disposed = true;
      clipboardBefore = null;
      host.removeEventListener("contextmenu", onContextMenu);
      host.removeEventListener("mousedown", onLinkDown, true);
      host.removeEventListener("mousedown", forgetSelection, true);
      host.removeEventListener("mouseup", onLinkUp, true);
      observer.disconnect();
      onData.dispose();
      onResize.dispose();
      onTitle.dispose();
      onProgramStatus.dispose();
      onPrompt.dispose();
      onSeenScroll.dispose();
      onSeenLineFeed.dispose();
      onSeenWrite.dispose();
      onSeenBuffer.dispose();
      clearSeen();
      onClipboard.dispose();
      onFindResults.dispose();
      searcher = null;
      pty?.kill();
      t.dispose();
      term = null;
    };
  });

  $effect(() => {
    const t = term;
    if (!active || !t) return;
    enableWebgl(t);
    const frame = requestAnimationFrame(refit);
    return () => {
      cancelAnimationFrame(frame);
      disableWebgl();
    };
  });

  /**
   * 「ここまで見た」の印。裏に回ったときに、最後に表に出していたカーソルの行（折り返す前の行の先頭）に印を付けておき、
   * 裏にある間に改行が届いていれば（出力が次の行へ進んでいれば）、表に戻ったときにその行の上端に区切りの線を引く
   * （その行から下が、見ていない間に出たもの）。改行で判定するので、タイトルの変更だけ・区画の大きさの変更だけでは
   * 引かない。スクロールバックから外れたら印は消える（xterm.js が印を捨てる）。代替画面（画面全体を描き直す
   * プログラム）では、行の位置に意味がないので付けない
   */
  let seenMarker: IMarker | null = null;
  let seenDecoration: IDecoration | null = null;
  /** 裏で受け取った出力に含まれていた改行の数（表に戻った後に解析したものも数える） */
  let hiddenLineFeeds = 0;
  /** まだ解析し終えていない書き込みごとの、受け取ったときに裏にあったか（解析の順） */
  const pendingWrites: boolean[] = [];
  /** 表に戻ったので、裏で受け取った出力を解析し終えたら線を引くかを決める */
  let seenPending = false;
  /** 区切りの線が画面より上にある（そこへ移るボタンを出す） */
  let seenAbove = $state(false);

  function clearSeen() {
    seenDecoration?.dispose();
    seenDecoration = null;
    seenMarker?.dispose();
    seenMarker = null;
    seenAbove = false;
  }

  function updateSeenAbove() {
    const t = term;
    const marker = seenMarker;
    seenAbove =
      !!t &&
      !!seenDecoration &&
      !!marker &&
      !marker.isDisposed &&
      t.buffer.active.type === "normal" &&
      marker.line < t.buffer.active.viewportY;
  }

  /** 区切りの線の行を画面の上端に出す（その行から下が、見ていない間に出た分） */
  function scrollToSeen() {
    const t = term;
    if (t && seenMarker && !seenMarker.isDisposed) t.scrollToLine(seenMarker.line);
    t?.focus();
  }

  /**
   * カーソルのある行の、折り返す前の行の先頭に印を付ける（折り返しの途中の行に付けると、区画を広げて折り返しが
   * なくなったときに xterm.js が印を捨てるため）
   */
  function markCursorLine(t: Terminal): IMarker | null {
    const buf = t.buffer.active;
    const cursor = buf.baseY + buf.cursorY;
    let start = cursor;
    while (start > 0 && buf.getLine(start)?.isWrapped) start--;
    return t.registerMarker(start - cursor) ?? null;
  }

  /** 区切りの線を引くかを決める（表に戻った後、裏で受け取った出力を解析し終えた時点で 1 回だけ） */
  function drawSeen() {
    const t = term;
    const marker = seenMarker;
    if (!t || !seenPending || pendingWrites.includes(true)) return;
    // 代替画面を出している間は決めずに待ち、通常の画面に戻ったときに決める（裏で進んだ通常の画面の位置を示すため）
    if (t.buffer.active.type !== "normal") return;
    seenPending = false;
    if (!marker || marker.isDisposed || hiddenLineFeeds === 0) return;
    const decoration = t.registerDecoration({ marker, width: t.cols, layer: "top" });
    if (!decoration) return;
    decoration.onRender((el) => el.classList.add("seen-line"));
    seenDecoration = decoration;
    marker.onDispose(() => {
      if (seenMarker === marker) clearSeen();
    });
    updateSeenAbove();
  }

  $effect(() => {
    const t = term;
    if (!t) return;
    if (!active) {
      clearSeen();
      seenPending = false;
      hiddenLineFeeds = 0;
      if (t.buffer.active.type === "normal") seenMarker = markCursorLine(t);
      return;
    }
    seenPending = true;
    drawSeen();
  });

  // 「前回の会話を続ける」のコマンドをシェルに打ち込んで実行する（プログラムの入力として送り、Enter も送る）
  $effect(() => {
    const request = runRequest;
    const t = term;
    if (!request || !t) return;
    t.input(`${request.text}\r`, false);
    onran?.();
  });

  // 差分からの指示を入力欄に貼る（括弧付き貼り付けに対応したプログラムには、改行を含めて 1 つの入力として渡る）
  $effect(() => {
    const request = pasteRequest;
    const t = term;
    if (!request || !t) return;
    // 括弧付き貼り付けを使っていないプログラム（シェルなど）では、改行で入力が確定し、タブで補完が動いてしまうので、
    // 改行とタブを空白にして貼る
    // （「Enter は押さない」ように。貼った文はコマンドとして動かさず、利用者が確かめてから送る）
    t.paste(t.modes.bracketedPasteMode ? request.text : request.text.replace(/[\r\n\t]+/g, " "));
    onpasted?.();
  });

  // ほかのウィンドウから Meguri に戻ったら、フォーカスしている区画の終わった知らせを見たことにする
  $effect(() => {
    const onFocus = () => {
      if (active && focused && records.markSeen()) emitStatus();
    };
    // ほかのウィンドウでのコピーを、このターミナルでの選択として扱わない
    const onBlur = () => (clipboardBefore = null);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  });

  // フォーカスしている区画で出ていればキー入力を受け、終わった知らせ（OSC 7501 の done）を見たことにする
  $effect(() => {
    void focusRequest;
    const t = term;
    if (!active || !focused || !t) return;
    if (records.markSeen()) emitStatus();
    const frame = requestAnimationFrame(() => {
      // 出力の検索の入力欄にいるとき（押して区画をフォーカスしたときなど）は、そちらに残す
      const at = document.activeElement;
      if (at instanceof HTMLInputElement && box.contains(at)) return;
      t.focus();
    });
    return () => cancelAnimationFrame(frame);
  });
</script>

<!-- 余白は外側に付ける。FitAddon は xterm の親要素（host）の大きさで行数を決めるので、host に padding があるとはみ出す -->
<div class="terminal" class:hidden={!active} bind:this={box}>
  <div class="host" bind:this={host}></div>
  {#if resumeLabel}
    <div class="resume">
      <button
        class="resume-go"
        title={tr("前回この位置で動かしていた {0} の会話を、この worktree で続きから開きます", resumeLabel)}
        onclick={() => onresume?.()}
      >
        ▶ {tr("前回の会話を続ける（{0}）", resumeLabel)}
      </button>
      <button class="resume-close" title={tr("閉じる")} aria-label={tr("閉じる")} onclick={() => ondismissresume?.()}>
        ×
      </button>
    </div>
  {/if}
  {#if seenAbove}
    <button class="seen-jump" title={tr("裏にある間に出た出力の始まりへ移る")} onclick={scrollToSeen}>
      ↑ {tr("ここまで見た")}
    </button>
  {/if}
  {#if finding}
    <FindBar
      seed={finding.seed}
      late={finding.late}
      results={findResults}
      onfind={find}
      onclose={closeFind}
      focusRequest={finding.focus}
      placeholder={tr("ターミナルの出力を検索")}
    />
  {/if}
</div>

<style>
  .terminal {
    position: absolute;
    inset: 0;
    padding: 6px 4px 4px 8px;
    background: var(--term-bg);
  }
  .host {
    width: 100%;
    height: 100%;
  }
  /* 「ここまで見た」の線（xterm.js の decoration の要素。印の行の上端に引く） */
  .host :global(.seen-line) {
    box-sizing: border-box;
    border-top: 2px dashed #7fdcf5;
    pointer-events: none;
  }
  .resume {
    position: absolute;
    top: 8px;
    right: 12px;
    z-index: 5;
    display: flex;
    gap: 2px;
    border: 1px solid #28465e;
    border-radius: 12px;
    background: #1e2630;
    font-size: 12px;
  }
  .resume button {
    padding: 2px 10px;
    border: none;
    border-radius: 12px;
    background: transparent;
    color: #dfe6ee;
    font-size: 12px;
  }
  .resume .resume-go {
    color: #7fdcf5;
  }
  .resume button:hover {
    background: #28465e;
  }
  .seen-jump {
    position: absolute;
    top: 8px;
    left: 50%;
    z-index: 5;
    padding: 2px 10px;
    border: 1px solid #28465e;
    border-radius: 12px;
    background: #1e2630;
    color: #dfe6ee;
    font-size: 12px;
    transform: translateX(-50%);
  }
  .seen-jump:hover {
    background: #28465e;
  }
  .hidden {
    display: none;
  }
</style>
