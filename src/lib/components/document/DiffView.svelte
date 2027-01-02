<script lang="ts">
  import type { DiffMode } from "$lib/domain/settings";
  import { tr } from "$lib/i18n/i18n.svelte";
  import { goToNextChunk, goToPreviousChunk, MergeView, unifiedMergeView } from "@codemirror/merge";
  import { EditorState, Prec } from "@codemirror/state";
  import { EditorView } from "@codemirror/view";
  import { onMount, untrack } from "svelte";
  import { selectedLines, viewerExtensions } from "$lib/editor/editor";
  import AgentNote from "$lib/components/document/AgentNote.svelte";
  import {
    CHIEF_DEST,
    lineNote,
    lineSummary,
    type AgentTargets,
    type LineRef,
    type QueueDest,
  } from "$lib/domain/agent";
  import { chiefExcerpt } from "$lib/domain/chief";
  import { diffExcerpt } from "$lib/editor/diffExcerpt";
  import { wholeLineChanges } from "$lib/editor/diffLines";
  import { lineDiffConfig } from "$lib/editor/lineDiff";
  import { coalesce, pollWhileActive } from "$lib/state/poll.svelte";
  import { fileStamp, gitShowText, readTextFile, type Change } from "$lib/ipc/files";
  import { isAppError } from "$lib/ipc/invoke";
  import { discardQuestion, type DiffBase } from "$lib/domain/changes";
  import { joinPath } from "$lib/domain/paths";
  import { diffNotice } from "$lib/domain/diffNotice";

  interface Props {
    /** アプリのエディタで保存した回数（増えたら、定期的な取り直しを待たずに読み直す） */
    savedTick?: number;
    /** UNC で読むので、既定のディストリビューションでも名前を渡す */
    distro: string;
    /** git を動かすディストリビューション（null なら既定） */
    gitDistro: string | null;
    worktree: string;
    /** リポジトリのルートからのパス */
    path: string;
    /** 名前を変えたときの元のパス（HEAD の側） */
    orig: string | null;
    /** 変更の種類（破棄のしかたが変わる） */
    status: Change["kind"];
    /** worktree の HEAD のコミット。変わったら（コミット・ブランチの切り替え）読み直す */
    headCommit: string | null;
    /** 比べる相手（左の側）。null なら HEAD。分岐点と比べるときは破棄を出さない（破棄は HEAD に戻すため） */
    base: DiffBase | null;
    onopen: () => void;
    /** 変更を破棄する（確認は済んでいる）。成功したらこのタブは閉じられ null、失敗したら理由の 1 行 */
    ondiscard: () => Promise<string | null>;
    /** 画面に出ているか。出ている間だけ、ほかで書き換えられていないかを見に行く */
    active: boolean;
    /** 表示の形を切り替えた（保存する） */
    onmode: (mode: DiffMode) => void;
    /** 開いたときの表示の形（最後に選んだもの） */
    initialMode: DiffMode;
    /** この worktree の、指示の送り先の候補 */
    agentTargets: () => AgentTargets;
    /** 選んだ行への指示を送る（dest は送り先） */
    /** 指示を送る。summary は worktree のメモに入れる要約（引用した中身を含めない）。送れたら true */
    onagent: (text: string, dest: string, summary: string) => boolean;
    /** 選んだ行への指示をためる（後でまとめて送る）。git のリポジトリでなければ渡さない */
    onqueue?: (ref: LineRef, comment: string, dest: QueueDest | null) => void;
  }
  let {
    savedTick = 0,
    distro,
    gitDistro,
    worktree,
    path,
    orig,
    status,
    headCommit,
    base,
    onopen,
    ondiscard,
    active,
    onmode,
    initialMode,
    agentTargets,
    onagent,
    onqueue,
  }: Props = $props();

  /** 最後に選んだ行（HEAD の側・作業中の側のどちらか） */
  let selection = $state<LineRef | null>(null);
  /** 指示を書いている行 */
  let noting = $state<LineRef | null>(null);

  /** 選んだ行を覚える。HEAD の側は名前を変える前のパス */
  function track(side: LineRef["side"]) {
    return EditorView.updateListener.of((u) => {
      if (!u.selectionSet) return;
      const lines = selectedLines(u.state);
      selection = lines && {
        path: side === "head" ? (orig ?? path) : path,
        // 名前を変える前の側でも、ためた指示から開くのは作業中のファイル
        ...(side === "head" && orig ? { workPath: path } : {}),
        side,
        ...lines,
        ...(base && side === "head" ? { base: base.label } : {}),
      };
    });
  }

  function queueNote(comment: string, dest: QueueDest | null) {
    if (!noting) return;
    onqueue?.(noting, comment, dest);
    noting = null;
  }

  /**
   * チーフへの質問に添える、選んだ箇所の差分。書いている間に差分を読み直しても、選んだときのものを送れるように、書き始めたときに作る
   */
  let excerpt = $state("");
  function startNote() {
    if (!selection) return;
    noting = selection;
    const { side, from, to } = selection;
    excerpt = chiefExcerpt(selection, diffExcerpt(head, work, side, from, to), "diff");
  }

  function sendNote(comment: string, dest: string) {
    if (!noting) return;
    // 送れなかったとき（長すぎる・送り先が閉じていた）は、書いた指示を残す
    const text = dest === CHIEF_DEST ? `${comment.trim()}\n\n${excerpt}` : lineNote(noting, comment);
    if (onagent(text, dest, lineSummary(noting, comment))) noting = null;
  }

  const question = $derived(
    discardQuestion({ path, orig, kind: status, staged: false, display_only: false, submodule: false }),
  );
  let discarding = $state(false);

  async function discard() {
    if (!question || discarding) return;
    discarding = true;
    try {
      // 成功すればこのタブは閉じられる。失敗したら理由をここにも出す（ステータスバーだけだと気づきにくい）
      const failed = await ondiscard();
      if (failed) error = failed;
    } finally {
      discarding = false;
    }
  }

  let host: HTMLDivElement;
  let mode = $state(untrack(() => initialMode));
  let error = $state("");
  /** 表示に現れない違い（改行の種類・読めないバイト） */
  let notice = $state("");
  let head = "";
  let work = "";
  /** 表示している中身を読む前の、作業中のファイルを見分ける値 */
  let stamp: string | null = null;
  let deleted = $state(false);
  /** HEAD になく、作業中のファイルだけがある（新規ファイル） */
  let added = $state(false);
  let merge: MergeView | null = null;
  let unified: EditorView | null = null;
  let closed = false;

  const collapse = { margin: 3, minSize: 4 };
  /** 左右に並べるときは、まとめて 1 つのスクロールにする（エディタは伸ばす） */
  const fitHeight = Prec.highest(
    EditorView.theme({ "&": { height: "auto" }, ".cm-scroller": { overflow: "visible" } }),
  );

  function scroller(): HTMLElement | null {
    return merge ? merge.dom : (unified?.scrollDOM ?? null);
  }

  function build() {
    const top = scroller()?.scrollTop ?? 0;
    merge?.destroy();
    unified?.destroy();
    merge = null;
    unified = null;
    selection = null;
    const ext = viewerExtensions(path, { readOnly: true, diff: true });
    if (added || deleted) {
      // 新規・削除のファイルは全部の行が変わっているので、変更の背景を付けずに中身だけを出す
      unified = new EditorView({
        parent: host,
        state: EditorState.create({ doc: added ? work : head, extensions: [...ext, track(added ? "work" : "head")] }),
      });
    } else if (mode === "split") {
      merge = new MergeView({
        a: { doc: head, extensions: [...ext, fitHeight, wholeLineChanges, track("head")] },
        b: { doc: work, extensions: [...ext, fitHeight, wholeLineChanges, track("work")] },
        parent: host,
        gutter: false,
        highlightChanges: true,
        collapseUnchanged: collapse,
        diffConfig: lineDiffConfig,
      });
    } else {
      unified = new EditorView({
        parent: host,
        state: EditorState.create({
          doc: work,
          extensions: [
            ...ext,
            unifiedMergeView({
              original: head,
              mergeControls: false,
              gutter: false,
              collapseUnchanged: collapse,
              diffConfig: lineDiffConfig,
            }),
            wholeLineChanges,
            track("work"),
          ],
        }),
      });
    }
    const s = scroller();
    if (s) s.scrollTop = top;
  }

  /** HEAD と作業中のファイルを読み直す（2 秒ごとの確認と重なっても 1 本ずつ） */
  const load = coalesce(async () => {
    if (closed) return;
    const file = joinPath(worktree, path);
    // 読む前に取るので、読んでいる間に書き換えられたら次の確認で読み直す。読めなかった（大きすぎる・バイナリなど）ときも、
    // ファイルが変わるまで読み直さない
    const before = await fileStamp(distro, file).catch(() => null);
    try {
      const [h, w] = await Promise.all([
        gitShowText(gitDistro, worktree, base?.rev ?? "HEAD", orig ?? path),
        // シンボリックリンクは git と同じく、リンクに書かれたパスを中身として比べる
        readTextFile(distro, file, true).catch((e) => {
          // ないときだけ削除したファイルとして出す（権限がない・WSL が止まっているなどはエラーとして出す）
          if (isAppError(e, "not_found")) return null;
          throw e;
        }),
      ]);
      if (closed) return;
      head = h ?? "";
      work = w?.text ?? "";
      deleted = w === null;
      added = h === null && w !== null;
      stamp = before;
      notice = diffNotice(head, work);
      error = "";
      build();
    } catch (e) {
      if (closed) return;
      error = String(e);
      stamp = before;
    }
  });

  function setMode(next: DiffMode) {
    mode = next;
    onmode(next);
    build();
  }

  function jump(next: boolean) {
    const v = merge?.b ?? unified;
    if (!v) return;
    (next ? goToNextChunk : goToPreviousChunk)({ state: v.state, dispatch: v.dispatch });
  }

  /** ほかで（ターミナルのエージェントが）書き換えたら読み直す */
  /**
   * 作業中のファイルが変わっていたら読み直す。表に出したとき・保存を知ったとき・定期的な確認が重なっても 1 本ずつ動かし、
   * 読み直し終えてから次を確かめる（同じ変更で差分を二度作り直して、選んだ行を消さないように）
   */
  const check = coalesce(async () => {
    if (document.visibilityState !== "visible") return;
    const now = await fileStamp(distro, joinPath(worktree, path)).catch(() => null);
    if (now !== stamp) await load();
  });

  // HEAD のコミット・比べる相手・元のパスが変わったら読み直す（作業中のファイルの最終更新では気づけない）。
  // 最初の読み込みは onMount で行う。分岐点と比べているときも、HEAD が変わったら読み直す（名前の変更の組が変わるため）
  let shown: string | undefined;
  $effect(() => {
    const key = JSON.stringify([headCommit, base?.rev ?? null, orig]);
    untrack(() => {
      if (shown !== undefined && key !== shown) void load();
      shown = key;
    });
  });

  // アプリで保存したら、定期的な確認を待たずに、このファイルが変わったかを確かめる（変わっていなければ読み直さず、
  // 選んだ行も残す。表に出ていない差分は、表に出たときに確かめる）
  let seenTick = untrack(() => savedTick);
  let checkWhenShown = false;
  $effect(() => {
    const tick = savedTick;
    if (tick === seenTick) return;
    seenTick = tick;
    untrack(() => {
      if (active) void check();
      else checkWhenShown = true;
    });
  });
  $effect(() => {
    if (!active || !checkWhenShown) return;
    checkWhenShown = false;
    untrack(() => void check());
  });

  onMount(() => {
    void load();
    return () => {
      closed = true;
      merge?.destroy();
      unified?.destroy();
    };
  });

  pollWhileActive(
    () => active,
    () => void check(),
    2000,
  );
</script>

<div class="diff">
  <div class="head">
    <div class="bar">
      <span class="path" title={joinPath(worktree, path)}>
        {#if orig}{orig} →
        {/if}{path}
      </span>
      <span class="note">
        {#if base}
          {added
            ? tr("新規ファイル（{0} との分岐点にない）", base.label)
            : deleted
              ? tr("削除したファイル（{0} との分岐点の内容）", base.label)
              : tr("{0} との分岐点 ↔ 作業中のファイル", base.label)}
        {:else}
          {added
            ? tr("新規ファイル（HEAD にない）")
            : deleted
              ? tr("削除したファイル（HEAD の内容）")
              : tr("HEAD ↔ 作業中のファイル")}
        {/if}
      </span>
      <div class="actions">
        {#if !added && !deleted}
          <button title={tr("前の変更")} onclick={() => jump(false)}>↑</button>
          <button title={tr("次の変更")} onclick={() => jump(true)}>↓</button>
        {/if}
        <div class="modes" role="tablist" class:hidden={added || deleted}>
          <button
            class:on={mode === "split"}
            role="tab"
            aria-selected={mode === "split"}
            onclick={() => setMode("split")}
          >
            {tr("左右")}
          </button>
          <button
            class:on={mode === "unified"}
            role="tab"
            aria-selected={mode === "unified"}
            onclick={() => setMode("unified")}
          >
            {tr("1 列")}
          </button>
        </div>
        <button
          title={selection
            ? tr("選んだ行についてエージェントに指示する")
            : tr("行を選ぶと、その行についてエージェントに指示できます")}
          disabled={!selection}
          onclick={startNote}
        >
          {tr("エージェントへ")}
        </button>
        {#if !deleted}<button title={tr("ファイルを開く（編集できます）")} onclick={onopen}>{tr("開く")}</button>{/if}
        {#if !base}
          <button
            class="danger"
            title={question
              ? tr("変更を破棄して HEAD の内容に戻す（元に戻せません）")
              : tr("conflict しているファイルは破棄できません")}
            disabled={!question || discarding}
            onclick={discard}
          >
            {status === "U" ? tr("削除") : tr("破棄")}
          </button>
        {/if}
        <button title={tr("読み直す")} onclick={() => load()}>↻</button>
      </div>
    </div>
    {#if noting}<AgentNote
        target={noting}
        targets={agentTargets()}
        chiefExcerpt={() => excerpt}
        onsend={sendNote}
        onqueue={onqueue && queueNote}
        oncancel={() => (noting = null)}
      />{/if}
  </div>
  {#if error}<p class="error">{error}</p>{:else if notice}<p class="notice">{notice}</p>{/if}
  <div class="editor" class:split={mode === "split"} bind:this={host}></div>
</div>

<style>
  .diff {
    position: absolute;
    inset: 0;
    display: grid;
    grid-template-rows: auto auto 1fr;
    background: var(--term-bg);
    color: var(--ink-text);
  }
  /* 区画が狭いときは、ボタンの並びを次の行に回す（1 行に詰めると、右端のボタンが切れてパスも見えなくなる） */
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 6px;
    min-width: 0;
    padding: 3px 8px;
    border-bottom: 1px solid var(--ink-border);
    font-size: 12px;
  }
  .path {
    min-width: 0;
    overflow: hidden;
    font-family: var(--mono);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .note {
    min-width: 0;
    overflow: hidden;
    color: var(--ink-muted);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* 右に寄せる。ボタンの並びより狭ければ、その中でも折り返す */
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 4px 6px;
    margin-left: auto;
  }
  button {
    flex: none;
    padding: 0 8px;
    border: 1px solid var(--ink-line);
    border-radius: 6px;
    background: transparent;
    color: var(--ink-text);
    font-size: 12px;
  }
  button:hover:not(:disabled) {
    background: var(--ink-hover);
  }
  button:disabled {
    opacity: 0.4;
  }
  button.danger {
    border-color: var(--ink-danger-border);
    color: var(--ink-danger);
  }
  button.danger:hover:not(:disabled) {
    background: var(--ink-danger-bg);
  }
  .modes.hidden {
    display: none;
  }
  .modes {
    display: flex;
  }
  .modes button {
    border-radius: 0;
  }
  .modes button:first-child {
    border-radius: 6px 0 0 6px;
  }
  .modes button:last-child {
    border-left: none;
    border-radius: 0 6px 6px 0;
  }
  .modes button.on {
    background: var(--ink-line);
    color: var(--ink-text);
  }
  .notice {
    margin: 0;
    padding: 4px 8px;
    color: var(--ink-text);
    font-size: 12px;
  }
  .error {
    margin: 0;
    padding: 4px 8px;
    background: var(--ink-danger-bg);
    color: var(--ink-danger);
    font-size: 12px;
  }
  .editor {
    min-height: 0;
    overflow: hidden;
  }
  /*
   * 変更の色。@codemirror/merge の既定は、行の背景がごく薄く、変わった文字に下線を引く。下線は文字に重なって
   * 読みにくいので引かず、行と変わった文字を背景の濃さで分ける（消した側は赤、足した側は緑）。
   * 変わった行は地と見分けられる濃さにし、その上の色分けの文字は editor.ts で明るくしてある（コントラスト比 5.5 以上）。
   * 変わった文字は背景をさらに濃くし、色分けをやめて白で書く（背景が濃いと色分けの色では読みにくい。10 以上）。
   * ただし、まるごと足した行・消した行（diffLines.ts が cm-wholeLineChange を付ける）は行の背景だけにし、
   * 変わった文字の強調は一部だけ変わった行に出す（GitHub と同じ）。
   * 既定の規則と詳細度が並ぶので !important で上書きする
   */
  .editor :global(.cm-merge-a .cm-changedLine),
  .editor :global(.cm-deletedChunk) {
    background-color: rgb(248 81 73 / 15%) !important;
  }
  .editor :global(.cm-merge-b .cm-changedLine),
  .editor :global(.cm-inlineChangedLine) {
    background-color: rgb(63 185 80 / 13%) !important;
  }
  .editor :global(.cm-merge-a .cm-line:not(.cm-wholeLineChange) .cm-changedText),
  .editor :global(.cm-deletedChunk .cm-deletedLine:not(.cm-wholeLineChange) .cm-deletedText) {
    background: rgb(248 81 73 / 28%) !important;
  }
  .editor :global(.cm-merge-b .cm-line:not(.cm-wholeLineChange) .cm-changedText) {
    background: rgb(63 185 80 / 26%) !important;
  }
  .editor :global(.cm-line:not(.cm-wholeLineChange) .cm-changedText),
  .editor :global(.cm-line:not(.cm-wholeLineChange) .cm-changedText *),
  .editor :global(.cm-deletedLine:not(.cm-wholeLineChange) .cm-deletedText),
  .editor :global(.cm-deletedLine:not(.cm-wholeLineChange) .cm-deletedText *) {
    color: #fff !important;
  }
  /* まるごと変わった行は、既定の下線も含めて文字の強調を消す */
  .editor :global(.cm-wholeLineChange .cm-changedText),
  .editor :global(.cm-wholeLineChange .cm-deletedText) {
    background: none !important;
  }
  /* 左右に並べるときは、差分の全体（.cm-mergeView）が 1 つのスクロールになる */
  .editor.split :global(.cm-mergeView) {
    height: 100%;
    overflow-y: auto;
  }
</style>
