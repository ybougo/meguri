<script lang="ts">
  import { tr } from "./i18n.svelte";
  import { FitAddon } from "@xterm/addon-fit";
  import { WebLinksAddon } from "@xterm/addon-web-links";
  import { WebglAddon } from "@xterm/addon-webgl";
  import { Terminal } from "@xterm/xterm";
  import "@xterm/xterm/css/xterm.css";
  import { onMount } from "svelte";
  import { parseReport, StatusRecords, type AgentStatus } from "./agentStatus";
  import { readText, writeText } from "./clipboard";
  import { openPty, type PtyHandle } from "./pty";
  import { matchShortcut } from "./shortcuts";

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
    /** 裏に回っている間に出力があった */
    onunread?: () => void;
    /** ターミナルの中のリンク（OSC 8）をクリックした。アプリの中では開かない */
    onlink?: (uri: string) => void;
    /** リンク（OSC 8 と、画面に出た URL）を Ctrl+クリックした。既定のブラウザで開く */
    onopenurl?: (uri: string) => void;
    /** 中のプログラムが知らせた状態（OSC 7501）が変わった */
    onstatus?: (status: AgentStatus | null) => void;
    onexit?: (code: number | null) => void;
    /** 起動してプロンプトが出たら一度だけ打ち込むコマンド（Enter も押す） */
    command?: string | null;
    /** プロンプトを出す前にシェルが実行するプリセット */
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
    onunread,
    onlink,
    onopenurl,
    onstatus,
    onexit,
    command = null,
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

  /** リンクにマウスを乗せたら行き先を出す（OSC 8 は見えている文字と行き先が違うことがある） */
  function showLink(uri: string) {
    host.title = tr("{0}\nCtrl+クリック（Alt+クリック）でブラウザで開く", uri);
  }

  /** URL に使える文字（RFC 3986）。日本語の括弧などで URL を切る */
  const URL_PATTERN = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g;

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
    if (at < 0) return null;
    for (const m of text.matchAll(URL_PATTERN)) {
      // 文の終わりの句読点や、対応のない閉じ括弧は URL に含めない
      let url = m[0].replace(/[.,;:!?'"]+$/, "");
      while (url.endsWith(")") && (url.match(/\(/g)?.length ?? 0) < (url.match(/\)/g)?.length ?? 0)) {
        url = url.slice(0, -1);
      }
      if (at >= m.index && at < m.index + url.length) return url;
    }
    return null;
  }
  function hideLink() {
    host.title = "";
  }
  let term = $state.raw<Terminal | null>(null);
  let fit: FitAddon | null = null;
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

    let pty: PtyHandle | null = null;
    let disposed = false;
    let exited = false;
    /**
     * PTY の ID が届く前の入力。ConPTY は起動直後にカーソル位置を問い合わせ（ESC[6n）、答えが返るまで何も出さない。
     * 出力は ID より先に届くことがあるので、xterm.js の答えを捨てずにためておき、ID が届いたら送る
     */
    let early = "";

    /** 選択している文字をコピーして選択を外す */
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
    t.attachCustomKeyEventHandler((e) => {
      if (matchShortcut(e) !== null) return false;
      if (e.type !== "keydown" || !e.ctrlKey || e.altKey || e.metaKey) return true;
      const key = e.key.toLowerCase();
      if (key === "c" && (e.shiftKey || t.hasSelection())) {
        e.preventDefault();
        copySelection();
        return false;
      }
      if (key === "v") {
        e.preventDefault();
        void paste();
        return false;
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
    host.addEventListener("mouseup", onLinkUp, true);

    // 起動時に打ち込むコマンドは、シェルが出力して少し止まったら（プロンプトが出たら）送る。起動直後の ConPTY は
    // カーソル位置の問い合わせの答えを待っているので、出力が来る前には送らない
    let pendingCommand = command ?? "";
    let gotOutput = false;
    let commandTimer: ReturnType<typeof setTimeout> | undefined;
    const sendCommandSoon = () => {
      if (!pendingCommand || !pty || !gotOutput) return;
      clearTimeout(commandTimer);
      commandTimer = setTimeout(() => {
        if (!pty || !pendingCommand) return;
        pty.write(`${pendingCommand}\r`);
        pendingCommand = "";
      }, 300);
    };

    openPty(
      { distro, cwd, cols: t.cols, rows: t.rows, startupCommand },
      (data) => {
        t.write(data);
        if (!active) onunread?.();
        gotOutput = true;
        sendCommandSoon();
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
        if (exited) return;
        pty = handle;
        if (early) handle.write(early);
        early = "";
        // 起動を待つ間にウィンドウの大きさが変わっていたら合わせる
        handle.resize(t.cols, t.rows);
        sendCommandSoon();
      })
      .catch((e) => t.write(tr("\u001b[31mシェルを起動できません: {0}\u001b[0m\r\n", e)));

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
    // OSC 133;A（シェルのプロンプトの始まり）。シェルが送る場合だけ。ほかの処理にも渡す
    const onPrompt = t.parser.registerOscHandler(133, (data) => {
      if (data.startsWith("A") && records.dropTransient()) emitStatus();
      return false;
    });
    const observer = new ResizeObserver(refit);
    observer.observe(host);

    return () => {
      disposed = true;
      clearTimeout(commandTimer);
      host.removeEventListener("contextmenu", onContextMenu);
      host.removeEventListener("mousedown", onLinkDown, true);
      host.removeEventListener("mouseup", onLinkUp, true);
      observer.disconnect();
      onData.dispose();
      onResize.dispose();
      onTitle.dispose();
      onProgramStatus.dispose();
      onPrompt.dispose();
      pty?.kill();
      t.dispose();
      term = null;
    };
  });

  // 画面に出たら WebGL で描き、大きさを合わせる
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

  // 差分からの指示を入力欄に貼る（括弧付き貼り付けに対応したプログラムには、改行を含めて 1 つの入力として渡る）
  $effect(() => {
    const request = pasteRequest;
    const t = term;
    if (!request || !t) return;
    t.paste(request.text);
    onpasted?.();
  });

  // ほかのウィンドウから Meguri に戻ったら、フォーカスしている区画の終わった知らせを見たことにする
  $effect(() => {
    const onFocus = () => {
      if (active && focused && records.markSeen()) emitStatus();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  });

  // フォーカスしている区画で出ていればキー入力を受け、終わった知らせ（OSC 7501 の done）を見たことにする
  $effect(() => {
    void focusRequest;
    const t = term;
    if (!active || !focused || !t) return;
    if (records.markSeen()) emitStatus();
    const frame = requestAnimationFrame(() => t.focus());
    return () => cancelAnimationFrame(frame);
  });
</script>

<!-- 余白は外側に付ける。FitAddon は xterm の親要素（host）の大きさで行数を決めるので、host に padding があるとはみ出す -->
<div class="terminal" class:hidden={!active}>
  <div class="host" bind:this={host}></div>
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
  .hidden {
    display: none;
  }
</style>
