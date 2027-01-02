<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import { FitAddon } from "@xterm/addon-fit";
  import { SearchAddon } from "@xterm/addon-search";
  import { WebLinksAddon } from "@xterm/addon-web-links";
  import { WebglAddon } from "@xterm/addon-webgl";
  import { Terminal } from "@xterm/xterm";
  import "@xterm/xterm/css/xterm.css";
  import { onMount, untrack } from "svelte";
  import {
    asKeyInput,
    inputState,
    parseReport,
    STATUS_REPLY,
    StatusRecords,
    type AgentStatus,
  } from "$lib/domain/agentStatus";
  import { clipboardSequence, readText, writeText } from "$lib/ipc/clipboard";
  import { openPty, type PtyHandle } from "$lib/ipc/pty";
  import { matchShortcut } from "$lib/domain/shortcuts";
  import { draftAfter, isTextKey } from "$lib/domain/draft";
  import { decodeOsc52 } from "$lib/domain/osc52";
  import { OutputThrottle } from "$lib/domain/outputThrottle";
  import { pastedText, urlAtCell } from "$lib/domain/terminalText";
  import FindBar from "$lib/components/common/FindBar.svelte";
  import { TerminalFind } from "$lib/state/terminalFind.svelte";

  interface Props {
    cwd: string;
    distro?: string | null;
    /** 画面に出ているか。裏に回っている間もシェルは動き続ける */
    active: boolean;
    /** フォーカスしている区画で出ているか（キー入力を受ける） */
    focused: boolean;
    /** 同じタブからもキー入力を戻せるよう、対応待ちに移るたびに更新される */
    focusRequest: number;
    /**
     * Ctrl+V でクリップボードに文字がなかったとき、画像をファイルにして貼る文を返す（画像がなければ null、
     * 置けなかったら空の文）
     */
    onpasteimage?: () => Promise<string | null>;
    /** 画像のパスを、置き終えるまでの間にキーを押した・表から外れたので貼らなかった（text は貼るはずだった文） */
    onpasteskipped?: (text: string) => void;
    /** 入力欄に貼る文（submit があれば、貼った後に Enter も押し、押せたかを渡して呼ぶ）。貼ったら onpasted を呼ぶ */
    pasteRequest?: { id: number; text: string; submit?: (sent: boolean) => void } | null;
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
    /** 中のプログラムが、状態の知らせ（OSC 7501）に対応しているか問い合わせてきた */
    onstatusquery?: () => void;
    /** 中のプログラムが知らせた状態（OSC 7501）が変わった。seen は、終わった知らせを見たことにしただけ（新しい報告ではない） */
    onstatus?: (status: AgentStatus | null, seen: boolean) => void;
    /** シェルのプロンプトに戻った（OSC 133 の A） */
    onprompt?: () => void;
    onexit?: (code: number | null) => void;
    /** シェルを開いた。distro はシェルを動かしているディストリビューション（分からなければ null） */
    onopen?: (distro: string | null) => void;
    /** 表から外れた（裏に回った・ほかのタブを出した） */
    onhide?: () => void;
    /** 利用者が何か入力した・貼った（最初の 1 回だけ） */
    ontouch?: () => void;
    /** 利用者が何か入力した・貼った（毎回） */
    oninput?: (draft: boolean) => void;
    /** 中の CLI の hook が知らせた状態（OSC 7501 の知らせがないときに使う） */
    hookState?: "idle" | "working" | null;
    /** 「前回の会話を続ける」に出す CLI の名前。出さなければ null */
    resumeLabel?: string | null;
    onresume?: () => void;
    ondismissresume?: () => void;
    /** 頼み方の例（チーフのターミナル）。押すと onexample を呼ぶ。出さなければ空 */
    examples?: string[];
    onexample?: (text: string) => void;
    /** プロンプトを出す前にシェルが実行するコマンド（起動プリセット・エージェントへの依頼） */
    startupCommand?: string | null;
    /** 文字の大きさ（px）。変えたら、その場で描き直して行と列の数を合わせ直す */
    fontSize?: number;
  }
  let {
    cwd,
    distro = null,
    active,
    focused,
    focusRequest,
    pasteRequest = null,
    onpasted,
    onpasteimage,
    onpasteskipped,
    fontSize = 14,
    ontitle,
    onoutput,
    onlink,
    onopenurl,
    onstatus,
    onprompt,
    onexit,
    onopen,
    onhide,
    ontouch,
    oninput,
    hookState = null,
    resumeLabel = null,
    onstatusquery,
    onresume,
    ondismissresume,
    examples = [],
    onexample,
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

  /** マウスの位置にある URL（画面に出ている文字から探す） */
  function urlAt(t: Terminal, e: MouseEvent): string | null {
    const screen = host.querySelector(".xterm-screen");
    if (!screen) return null;
    const rect = screen.getBoundingClientRect();
    const col = Math.floor(((e.clientX - rect.left) / rect.width) * t.cols);
    const row = Math.floor(((e.clientY - rect.top) / rect.height) * t.rows);
    if (col < 0 || col >= t.cols || row < 0 || row >= t.rows) return null;
    const buf = t.buffer.active;
    return urlAtCell(buf, t.cols, buf.viewportY + row, col);
  }
  function hideLink() {
    host.title = "";
  }
  let term = $state.raw<Terminal | null>(null);
  let fit: FitAddon | null = null;

  /** 出力の検索（Ctrl+F） */
  const finder = new TerminalFind({ sequence: clipboardSequence, readText });
  /** 中のプログラムへの入力（キー・貼り付けなど）の回数（画像を置いている間や、貼ってから Enter を押すまでに入力があったかを見る） */
  let typed = 0;
  let touched = false;
  /** 中の CLI の状態（分からなければ null） */
  const cliState = () => inputState(records.summary(), hookState);
  /** 直前に押したキー */
  let lastKey = "";
  /** 直前に文字のキーを押した時刻 */
  let lastTextAt = -Infinity;
  /** 入力欄の文を送ったか消した回数（貼った文が残っているかを見る） */
  let emptied = 0;
  /** draft は、入力欄に文が残るか（false なら、送ったか消した）。どちらでもないキーなら null */
  function touch(draft: boolean | null = true) {
    if (draft === false) emptied++;
    if (draft !== null) oninput?.(draft);
    if (touched) return;
    touched = true;
    ontouch?.();
  }
  /** 表から外れた回数（同じく、画像を置いている間に裏に回ったかを見る） */
  let hiddenCount = 0;

  /** 出力の検索を閉じ、ターミナルにキー入力を戻す */
  function closeFind() {
    finder.close();
    term?.focus();
  }
  let webgl: WebglAddon | null = null;
  const records = new StatusRecords();
  const emitStatus = (seen = false) => onstatus?.(records.summary(), seen);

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

  /** 貼った文を 1 つの入力として受け取り終えるまで、Enter を押すのを待つ時間 */
  const SUBMIT_DELAY_MS = 200;

  /** 表示されているときだけ大きさを合わせる（display: none の間は大きさが 0 になる） */
  function refit() {
    if (fit && host.offsetParent !== null) fit.fit();
  }

  onMount(() => {
    const t = new Terminal({
      fontFamily: '"Cascadia Mono", "BIZ UDGothic", Consolas, monospace',
      fontSize: untrack(() => fontSize),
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
        activate: (e, uri) => {
          // 右クリックは貼り付けに使うので、リンクの上でもコピーしない
          if (e.button !== 0) return;
          if (e.ctrlKey) onopenurl?.(uri);
          else onlink?.(uri);
        },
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
    finder.searcher = search;
    const onFindResults = search.onDidChangeResults(({ resultIndex, resultCount }) =>
      finder.showResults(resultIndex, resultCount),
    );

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

    /** 利用者の貼った文を入れる（読むのを待つ間に自動の文が貼られていても、続けて Enter を押さないように数える） */
    function insert(text: string) {
      typed++;
      t.paste(text);
    }

    /**
     * クリップボードの文字を貼り付ける。文字がなく画像があれば、画像をファイルにしてそのパスを貼る（落としたファイルと
     * 同じ形）。どちらもなければ Ctrl+V をそのまま送り、中のプログラムに任せる
     */
    async function paste() {
      typed++;
      touch();
      // 文字を読み始めてから画像を置き終えるまでに、キーを押した・一度でも表から外れたら画像のパスは貼らない（Enter で
      // 確定した後のプロンプトや、裏のターミナルに入らないように）
      const before = { typed, hidden: hiddenCount };
      const text = await readText();
      if (text) return insert(pastedText(text));
      const image = onpasteimage ? await onpasteimage() : null;
      const changed = typed !== before.typed || hiddenCount !== before.hidden || !active;
      if (image && changed) onpasteskipped?.(image);
      else if (image) insert(image);
      else if (image === null && pty) pty.write("\x16");
    }

    // キー操作:
    // - アプリのキー操作はシェルに送らず、ウィンドウの keydown で処理させる
    // - Ctrl+C は選択があればコピー、なければ ^C（割り込み）。Ctrl+Shift+C はコピー
    // - Ctrl+V / Ctrl+Shift+V は貼り付け
    // - Ctrl+F は出力の検索（シェルの forward-char には届かなくなる。→ で代わりになる）
    t.attachCustomKeyEventHandler((e) => {
      if (matchShortcut(e) !== null) return false;
      if (e.type === "keydown" && e.ctrlKey && !e.altKey && !e.metaKey) {
        const key = e.key.toLowerCase();
        if (key === "f" && !e.shiftKey) {
          e.preventDefault();
          finder.open(t.getSelection());
          return false;
        }
        if (key === "c" && (e.shiftKey || t.hasSelection())) {
          e.preventDefault();
          copySelection();
          return false;
        }
        if (key === "v") {
          e.preventDefault();
          finder.typed();
          void paste();
          return false;
        }
      }
      // 中のプログラムに送るキーを打ったら、前に選んだ文字は捨てる（Ctrl などを押しただけでは捨てない。Ctrl+F の前に届く）
      if (e.type === "keydown" && !MODIFIER_KEYS.has(e.key)) {
        typed++;
        // Shift+PageUp / PageDown は出力をスクロールするだけで、シェルには届かない
        if (!(e.shiftKey && (e.key === "PageUp" || e.key === "PageDown"))) {
          const state = cliState();
          const busy = state === "working" || state === "blocked";
          touch(draftAfter(e, { lastKey, sinceText: e.timeStamp - lastTextAt, busy }));
          if (isTextKey(e)) lastTextAt = e.timeStamp;
        }
        lastKey = e.key;
        finder.typed(e.ctrlKey && e.key.toLowerCase() === "c");
      }
      return true;
    });
    t.open(host);
    refit();
    term = t;

    // 右クリック: 選択があればコピー、なければ貼り付け
    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      if (t.hasSelection()) copySelection();
      else void paste();
    };
    host.addEventListener("contextmenu", onContextMenu);

    // ブラウザの貼り付け（Shift+Insert など）は xterm.js がそのまま貼るので、先に受け取って制御文字を除く
    const onNativePaste = (e: ClipboardEvent) => {
      touch();
      e.preventDefault();
      e.stopPropagation();
      const text = e.clipboardData?.getData("text/plain");
      if (text) insert(pastedText(text));
    };
    host.addEventListener("paste", onNativePaste, true);
    const onBeforeInput = () => {
      typed++;
      touch();
    };
    // キーを押さない入力（絵文字のパネル・音声入力など）
    host.addEventListener("beforeinput", onBeforeInput, true);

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
      finder.mouseDown(e.button === 0 && t.modes.mouseTrackingMode !== "none");
    };
    host.addEventListener("mousedown", forgetSelection, true);
    host.addEventListener("mouseup", onLinkUp, true);

    openPty(
      { distro, cwd, cols: t.cols, rows: t.rows, startupCommand },
      (data) => {
        outputs.record(active);
        t.write(data);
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
    // ConPTY は、キー入力の形で受けられるなら起動直後に頼んでくる（答えは xterm.js の既定に任せる）
    let keyInput = false;
    const onKeyInputMode = t.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
      if (params.includes(9001)) keyInput = true;
      return false;
    });
    // OSC 7501: 問い合わせには対応していると答え、報告は記録する。表示中なら終わった知らせはすぐ見たことにする
    const onProgramStatus = t.parser.registerOscHandler(7501, (data) => {
      if (data.trim() === "?") {
        t.input(keyInput ? asKeyInput(STATUS_REPLY) : STATUS_REPLY, false);
        onstatusquery?.();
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
      finder.receiveSelection(decodeOsc52(data) ?? "");
      return false;
    });
    // OSC 133;A（シェルのプロンプトの始まり）。シェルが送る場合だけ。ほかの処理にも渡す
    const onPrompt = t.parser.registerOscHandler(133, (data) => {
      if (data.startsWith("A")) {
        if (records.dropTransient()) emitStatus();
        onprompt?.();
      }
      return false;
    });
    const observer = new ResizeObserver(refit);
    observer.observe(host);

    return () => {
      disposed = true;
      finder.forgetClipboard();
      host.removeEventListener("contextmenu", onContextMenu);
      host.removeEventListener("paste", onNativePaste, true);
      host.removeEventListener("beforeinput", onBeforeInput, true);
      host.removeEventListener("mousedown", onLinkDown, true);
      host.removeEventListener("mousedown", forgetSelection, true);
      host.removeEventListener("mouseup", onLinkUp, true);
      observer.disconnect();
      onData.dispose();
      onResize.dispose();
      onTitle.dispose();
      onKeyInputMode.dispose();
      onProgramStatus.dispose();
      onPrompt.dispose();
      onClipboard.dispose();
      onFindResults.dispose();
      finder.searcher = null;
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
    // 裏で開いたターミナルは、表に出してから文字の幅を測るので、測り終えた後にもう一度合わせる
    const later = setTimeout(refit, 150);
    return () => {
      hiddenCount++;
      cancelAnimationFrame(frame);
      clearTimeout(later);
      disableWebgl();
    };
  });

  $effect(() => {
    const t = term;
    const size = fontSize;
    if (!t || t.options.fontSize === size) return;
    t.options.fontSize = size;
    refit();
  });

  // 差分からの指示を入力欄に貼る（括弧付き貼り付けに対応したプログラムには、改行を含めて 1 つの入力として渡る）
  $effect(() => {
    const request = pasteRequest;
    const t = term;
    if (!request || !t) return;
    untrack(() => touch());
    typed++;
    // 括弧付き貼り付けを使っていないプログラム（シェルなど）では、改行で入力が確定し、タブで補完が動いてしまうので、
    // 改行とタブを空白にして貼る
    // （「Enter は押さない」ように。貼った文はコマンドとして動かさず、利用者が確かめてから送る）
    // 文にはリポジトリのファイル名やほかのエージェントの書いた題が入るので、端末の制御として読まれる文字を除く
    const text = pastedText(request.text);
    t.paste(t.modes.bracketedPasteMode ? text : text.replace(/[\r\n\t]+/g, " "));
    // Enter まで押すのは、CLI の入力欄だと分かるときだけ。待つ間に、利用者がキーを押したか、CLI が承認や質問の画面に
    // 変わったら押さない（別のものへの答えにならないように）
    const { submit } = request;
    if (submit) {
      const before = typed;
      const emptiedBefore = emptied;
      const ready = t.modes.bracketedPasteMode;
      setTimeout(() => {
        const state = cliState();
        const sends = ready && term === t && typed === before && (state === "idle" || state === "done");
        if (sends) t.input("\r");
        // 貼った後に CLI が作業を始めて打ちかけの印が消えていても、利用者が送ったか消したのでなければ、文は
        // 入力欄に残っている
        else if (emptied === emptiedBefore) touch();
        submit(sends);
      }, SUBMIT_DELAY_MS);
    }
    onpasted?.();
  });

  // ほかのウィンドウから Meguri に戻ったら、フォーカスしている区画の終わった知らせを見たことにする
  $effect(() => {
    const onFocus = () => {
      if (active && focused && records.markSeen()) emitStatus(true);
    };
    // ほかのウィンドウでのコピーを、このターミナルでの選択として扱わない
    const onBlur = () => finder.forgetClipboard();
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
    if (records.markSeen()) emitStatus(true);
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
  {#if examples.length > 0}
    <div class="examples">
      <span>{tr("頼み方の例")}</span>
      {#each examples as example (example)}
        <button title={tr("入力欄に貼ります（Enter は押しません）")} onclick={() => onexample?.(example)}>
          {example}
        </button>
      {/each}
    </div>
  {/if}
  {#if finder.finding}
    <FindBar
      seed={finder.finding.seed}
      late={finder.finding.late}
      results={finder.results}
      onfind={(text, options, backward, incremental) => finder.find(text, options, backward, incremental)}
      onclose={closeFind}
      focusRequest={finder.finding.focus}
      placeholder={tr("ターミナルの出力を検索")}
    />
  {/if}
</div>

<style>
  .terminal {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    padding: 6px 4px 4px 8px;
    background: var(--term-bg);
  }
  .host {
    flex: 1;
    width: 100%;
    min-height: 0;
  }
  /* 中のプログラムの入力欄は下端に出ることが多いので、重ねずにその下に置く */
  .examples {
    display: flex;
    flex: none;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 6px;
    padding: 6px 4px 2px 0;
    color: var(--ink-muted);
    font-size: 12px;
  }
  .examples button {
    max-width: 100%;
    padding: 1px 10px;
    border: 1px solid var(--ink-line);
    border-radius: 12px;
    background: transparent;
    color: var(--ink-text);
    font-size: 12px;
    text-align: left;
  }
  .examples button:hover {
    background: var(--ink-hover);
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
  .hidden {
    display: none;
  }
</style>
