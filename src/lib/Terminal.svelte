<script lang="ts">
  import { FitAddon } from "@xterm/addon-fit";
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
    ontitle?: (title: string) => void;
    /** 裏に回っている間に出力があった */
    onunread?: () => void;
    /** ターミナルの中のリンク（OSC 8）をクリックした。アプリの中では開かない */
    onlink?: (uri: string) => void;
    /** 中のプログラムが知らせた状態（OSC 7501）が変わった */
    onstatus?: (status: AgentStatus | null) => void;
    onexit?: (code: number | null) => void;
    /** 起動してプロンプトが出たら一度だけ打ち込むコマンド（Enter も押す） */
    command?: string | null;
  }
  let {
    cwd,
    distro = null,
    active,
    focused,
    ontitle,
    onunread,
    onlink,
    onstatus,
    onexit,
    command = null,
  }: Props = $props();

  /** 真っ黒・真っ白を避けた落ち着いた配色（背景は app.css の --term-bg と合わせる） */
  const THEME = {
    background: "#1f2128",
    foreground: "#d8dbe2",
    cursor: "#e6e8ee",
    cursorAccent: "#1f2128",
    selectionBackground: "#3d4660",
  };

  let host: HTMLDivElement;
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
      // リンク（OSC 8）は、既定ではアプリの中に新しいウィンドウを開いてしまう。開かずに知らせるだけにする
      linkHandler: { activate: (_e, uri) => onlink?.(uri) },
    });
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
      { distro, cwd, cols: t.cols, rows: t.rows },
      (data) => {
        t.write(data);
        if (!active) onunread?.();
        gotOutput = true;
        sendCommandSoon();
      },
      (code) => {
        t.write(`\r\n\x1b[2m[シェルが終了しました（終了コード ${code ?? "不明"}）]\x1b[0m\r\n`);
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
      .catch((e) => t.write(`\x1b[31mシェルを起動できません: ${e}\x1b[0m\r\n`));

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
        // 終わった知らせは、フォーカスしている区画で出ていれば見たことにする（ほかの区画では印を残す）
        if (focused) records.markSeen();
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

  // フォーカスしている区画で出ていればキー入力を受け、終わった知らせ（OSC 7501 の done）を見たことにする
  $effect(() => {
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
