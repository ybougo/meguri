<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import { EditorState, Text } from "@codemirror/state";
  import { EditorView } from "@codemirror/view";
  import { onMount, tick, untrack } from "svelte";
  import { revealLine, selectedLines, viewerExtensions } from "$lib/editor/editor";
  import {
    applyFind,
    clearFind,
    clearWorkspaceFind,
    currentFind,
    findResults,
    reloadFindState,
    replaceFind,
    showWorkspaceMatch,
    syncFileFind,
  } from "$lib/editor/find";
  import type { FindOptions, FindQuery, FindResults } from "$lib/domain/find";
  import FindBar from "$lib/components/common/FindBar.svelte";
  import { chiefExcerpt } from "$lib/domain/chief";
  import AgentNote from "$lib/components/document/AgentNote.svelte";
  import {
    CHIEF_DEST,
    lineNote,
    lineSummary,
    type AgentTargets,
    type LineRef,
    type QueueDest,
  } from "$lib/domain/agent";
  import { setOriginal } from "$lib/editor/changeGutter";
  import { coalesce, pollWhileActive } from "$lib/state/poll.svelte";
  import { fileMtime, gitHeadText, readTextFile, writeTextFile, type FileText } from "$lib/ipc/files";
  import { isAppError } from "$lib/ipc/invoke";
  import type { HeadRef } from "$lib/domain/changes";

  interface Props {
    /** UNC で読むので、既定のディストリビューションでも名前を渡す */
    distro: string;
    /** WSL の絶対パス */
    path: string;
    /** 見出しに出すパス（worktree からの相対パス） */
    label: string;
    /** 開いたときに移る行（1 から） */
    line: number | null;
    /** 行に移るよう頼んだ回数（同じ行を開き直したときも、その行に移り直す） */
    reveal: number;
    /** 全文検索から開いたときの探した語。強調して、行の一致を選ぶ */
    find: FindQuery | null;
    /** 区画で引き継ぐファイル内検索。null なら検索バーを閉じている */
    fileFind: FindQuery | null;
    onfilefind: (query: FindQuery | null) => void;
    oncopy: (text: string, what: string) => void;
    /** 保存していない変更があるかが変わった */
    ondirty: (dirty: boolean) => void;
    /** 保存した（変更の一覧や差分を、定期的な取り直しを待たずに読み直すため）。written は書き込んだパス（リンクならリンク先） */
    onsaved?: (written: string) => void;
    /** シンボリックリンクをたどって開いたときのリンク先（たどっていなければ null） */
    onreal?: (real: string | null) => void;
    /** 画面に出ているか。出ている間だけ、ほかで書き換えられていないかを見に行く */
    active: boolean;
    /** git の worktree の中のファイルなら、変わった行に印を付けるための HEAD の場所 */
    head: HeadRef | null;
    /** 開いたときにファイルがなかった（消したファイル・名前を変える前のパスなら、差分に切り替えられる） */
    onmissing?: () => void;
    /** この worktree の、指示の送り先の候補 */
    agentTargets: () => AgentTargets;
    /** 指示に書くパス（送り先の worktree からの相対パス） */
    notePath: string;
    /** 選んだ行への指示を送る（dest は送り先） */
    /** 指示を送る。summary は worktree のメモに入れる要約（引用した中身を含めない）。送れたら true */
    onagent: (text: string, dest: string, summary: string) => boolean;
    /** 選んだ行への指示をためる（後でまとめて送る）。git のリポジトリでなければ渡さない */
    onqueue?: (ref: LineRef, comment: string, dest: QueueDest | null) => void;
  }
  let {
    distro,
    path,
    label,
    line,
    reveal,
    find,
    fileFind,
    onfilefind,
    oncopy,
    ondirty,
    onsaved,
    onreal,
    active,
    head,
    onmissing,
    agentTargets,
    notePath,
    onagent,
    onqueue,
  }: Props = $props();

  let selection = $state<LineRef | null>(null);
  /** 指示を書いている行 */
  let noting = $state<LineRef | null>(null);
  // 行の参照の基準（worktree からのパス）が変わったら（タブを別の区画へ動かしたときなど）、前の基準で選んだ行と書きかけの
  // 指示は捨てる（別のファイルを指してしまうため）
  $effect(() => {
    void notePath;
    untrack(() => {
      selection = null;
      noting = null;
    });
  });

  function queueNote(comment: string, dest: QueueDest | null) {
    if (!noting) return;
    // 保存していない編集があると、行番号と中身がファイルと違うことがあるので、中身も添える
    onqueue?.({ ...noting, unsaved: dirty }, comment, dest);
    noting = null;
  }

  function sendNote(comment: string, dest: string) {
    if (!noting) return;
    // 保存していない編集があると、行番号と中身がファイルと違うことがあるので、中身も添える
    // 送れなかったとき（長すぎる・送り先が閉じていた）は、書いた指示を残す
    const ref = { ...noting, unsaved: dirty };
    const text =
      dest === CHIEF_DEST ? `${comment.trim()}\n\n${chiefExcerpt(ref, ref.text, "")}` : lineNote(ref, comment);
    if (onagent(text, dest, lineSummary(noting, comment))) noting = null;
  }

  let host: HTMLDivElement;
  let view: EditorView | null = null;

  let findBar = $state<{ focus(): void }>();
  let findState = $state<FindResults | null>(null);

  function openFind(seed: string) {
    const current = fileFind ?? (view && currentFind(view));
    onFind(
      seed || current?.text || "",
      {
        caseSensitive: current?.caseSensitive ?? false,
        wholeWord: current?.wholeWord ?? false,
        regex: current?.regex ?? false,
      },
      false,
      true,
    );
    void tick().then(() => {
      if (active) findBar?.focus();
    });
  }

  function onFind(text: string, options: FindOptions, backward: boolean, incremental: boolean) {
    if (incremental) onfilefind({ text, ...options });
    if (!view) return;
    applyFind(view, text, options, backward ? "prev" : incremental ? "near" : "next");
    findState = findResults(view);
  }

  function onReplace(replacement: string, all: boolean) {
    if (!view) return;
    replaceFind(view, replacement, all);
    findState = findResults(view);
  }

  /** 検索のバーを閉じる。バーが閉じていれば全文検索の下線を消す */
  function closeFind(): boolean {
    if (!fileFind) return view ? clearWorkspaceFind(view) : false;
    onfilefind(null);
    findState = null;
    if (view) {
      clearFind(view);
      view.focus();
    }
    return true;
  }

  /** 行に移る。全文検索から開いたときは、探した語に下線を引く */
  function goToLine(v: EditorView, target: number, query: FindQuery | null) {
    if (query) showWorkspaceMatch(v, query, target);
    else revealLine(v, target);
  }
  let closed = false;
  /** 最後に読んだ・保存した中身（保存していない変更があるかの判定に使う） */
  let saved: Text | null = null;
  let mtime: number | null = null;
  let dirty = $state(false);
  let readOnly = $state(false);
  let error = $state("");
  let note = $state("");
  /** 保存していない変更がある間に、ほかで書き換えられた */
  let external = $state(false);
  /** 保存しようとしたら、ほかで書き換えられていた */
  let conflict = $state(false);
  let saving = $state(false);
  let saveVersion = 0;
  /** HEAD の中身（HEAD にない・git の外なら null） */
  let original: Text | null = null;
  /** シンボリックリンクをたどって読んだときのリンク先（最終更新の確認と保存はこちらに対して行う） */
  let real: string | null = null;

  /** 変わった行の印を付け直す。リンクの HEAD の中身はリンクに書かれたパスなので、たどった中身とは比べない */
  function applyOriginal() {
    view?.dispatch({ effects: setOriginal.of(real === null ? original : null) });
  }

  async function loadHead(ref: HeadRef | null, key: string) {
    let text: string | null = null;
    if (ref) text = await gitHeadText(ref.gitDistro, ref.worktree, ref.path).catch(() => null);
    if (key !== headKey) return;
    original = text === null ? null : Text.of(text.split(/\r\n?|\n/));
    applyOriginal();
  }

  // HEAD の場所かコミットが変わったら読み直す（コミット・ブランチの切り替えで変わる）
  const headKey = $derived(head ? `${head.worktree}\0${head.path}\0${head.commit}` : "");
  $effect(() => {
    const key = headKey;
    void loadHead(
      untrack(() => head),
      key,
    );
  });

  function setDirty(next: boolean) {
    if (next === dirty) return;
    dirty = next;
    ondirty(next);
  }

  /** 読み直した中身の読み取り専用設定と改行コードを反映し、元に戻す履歴を作り直す */
  function setDoc(file: FileText) {
    const state = EditorState.create({
      doc: file.text,
      extensions: [
        ...viewerExtensions(path, {
          readOnly: file.lossy,
          changes: true,
          lineSeparator: file.text.includes("\r\n") ? "\r\n" : undefined,
          onSave: () => void save(),
          find: {
            onopen: (_v, seed) => openFind(seed),
            onclose: closeFind,
          },
        }),
        EditorView.updateListener.of((u) => {
          if (fileFind && active && (u.selectionSet || u.docChanged)) findState = findResults(u.view);
          if (u.docChanged && saved) setDirty(!u.state.doc.eq(saved));
          if (u.selectionSet || u.docChanged) {
            const lines = selectedLines(u.state);
            selection = lines && { path: notePath, side: "work", ...lines };
          }
        }),
      ],
    });
    selection = null;
    if (view) {
      const top = view.scrollDOM.scrollTop;
      reloadFindState(view, state);
      view.scrollDOM.scrollTop = top;
      note = tr("読み直しました {0}", new Date().toLocaleTimeString());
    } else {
      view = new EditorView({ parent: host, state });
      if (line) goToLine(view, line, find);
    }
    if (active) syncFileFind(view, fileFind);
    findState = active && fileFind ? findResults(view) : null;
    readOnly = file.lossy;
    applyOriginal();
    saved = view.state.doc;
  }

  /**
   * 読む。initial は開いたとき、manual は利用者が読み直しを選んだとき（保存していない変更は捨てる）、
   * auto はほかで書き換えられたのに気づいたとき（読んでいる間に編集・保存されていたら上書きせずに知らせる）
   */
  async function load(how: "initial" | "manual" | "auto") {
    const before = view?.state.doc;
    const version = saveVersion;
    try {
      const f = await readTextFile(distro, path);
      if (closed) return;
      if (saving || version !== saveVersion || (how === "auto" && view?.state.doc !== before)) {
        if (how === "auto") external = true;
        return;
      }
      error = "";
      real = f.real;
      onreal?.(real);
      setDoc(f);
      mtime = f.mtime;
      external = false;
      conflict = false;
      setDirty(false);
    } catch (e) {
      if (closed || version !== saveVersion) return;
      error = String(e);
      if (how === "initial" && isAppError(e, "not_found")) onmissing?.();
    }
  }

  /** 保存する。force でなければ、開いた後にほかで書き換えられていたときは書かない */
  async function save(force = false) {
    if (!view || readOnly || saving) return;
    saving = true;
    saveVersion++;
    const doc = view.state.doc;
    try {
      // doc.toString() は常に LF でつなぐ。sliceDoc() は設定した改行コード（CRLF のファイルは CRLF）でつなぐ
      mtime = await writeTextFile(distro, real ?? path, view.state.sliceDoc(), force ? null : mtime);
      if (closed) return;
      saved = doc;
      setDirty(!view.state.doc.eq(doc));
      external = false;
      conflict = false;
      error = "";
      note = tr("保存しました {0}", new Date().toLocaleTimeString());
      onsaved?.(real ?? path);
    } catch (e) {
      if (closed) return;
      if (isAppError(e, "conflict")) conflict = true;
      else error = String(e);
    } finally {
      saving = false;
    }
  }

  /** ほかで（ターミナルのエージェントが）書き換えたら読み直す。保存していない変更があるときは知らせるだけ */
  async function check() {
    if (!active || document.visibilityState !== "visible" || !view || saving) return;
    const version = saveVersion;
    const m = await fileMtime(distro, real ?? path).catch(() => null);
    if (closed || !active || version !== saveVersion) return;
    if (m === null) error = tr("ファイルが見つかりません（消えたか、名前が変わりました）");
    else if (mtime !== null && m !== mtime) {
      if (dirty) external = true;
      else await load("auto");
    }
  }

  // 自動の確認と手動の読み直しを重ねない。手動で頼まれたときは、次の読み込みでその操作を行う
  let requested: "initial" | "manual" | null = null;
  const reload = coalesce(async () => {
    const how = requested;
    requested = null;
    if (closed || saving) return;
    if (how) await load(how);
    else await check();
  });

  function reread() {
    requested = "manual";
    void reload();
  }

  onMount(() => {
    requested = "initial";
    void reload();
    return () => {
      closed = true;
      view?.destroy();
      view = null;
    };
  });

  pollWhileActive(
    () => active,
    () => void reload(),
    2000,
  );

  // 別のファイルから戻ったときも、区画で現在選んでいる語を使う
  $effect(() => {
    const query = fileFind;
    if (!active) return;
    untrack(() => {
      if (view && (syncFileFind(view, query) || findState === null)) {
        findState = query ? findResults(view) : null;
      }
    });
  });

  // 同じファイルを開き直したら（同じ行でも、スクロールした後なら）、その行に移る
  $effect(() => {
    void reveal;
    const target = line;
    const query = find;
    untrack(() => {
      if (view && target) goToLine(view, target, query);
    });
  });
</script>

<div class="file">
  <div class="head">
    <div class="bar">
      <span class="path" title={path}>{label}</span>
      {#if dirty}<span class="dirty" title={tr("保存していない変更があります（Ctrl+S で保存）")}>●</span>{/if}
      {#if readOnly}<span class="note">{tr("UTF-8 として読めない部分があるので編集できません")}</span>{/if}
      {#if note && !readOnly}<span class="note">{note}</span>{/if}
      <div class="actions">
        {#if !readOnly}<button title={tr("保存（Ctrl+S）")} disabled={!dirty} onclick={() => save()}>
            {tr("保存")}
          </button>{/if}
        <button
          title={selection
            ? tr("選んだ行についてエージェントに指示する")
            : tr("行を選ぶと、その行についてエージェントに指示できます")}
          disabled={!selection}
          onclick={() => (noting = selection)}
        >
          {tr("エージェントへ")}
        </button>
        <button title={tr("パスをコピー")} onclick={() => oncopy(path, tr("パス"))}>{tr("コピー")}</button>
        <button
          title={dirty ? tr("読み直す（保存していない変更は捨てます）") : tr("読み直す")}
          disabled={saving}
          onclick={reread}
        >
          ↻
        </button>
      </div>
    </div>
    {#if noting}<AgentNote
        target={noting}
        targets={agentTargets()}
        chiefExcerpt={() => (noting ? chiefExcerpt({ ...noting, unsaved: dirty }, noting.text, "") : "")}
        onsend={sendNote}
        onqueue={onqueue && queueNote}
        oncancel={() => (noting = null)}
      />{/if}
  </div>
  {#if conflict}
    <p class="warn">
      {tr("開いた後にほかで書き換えられたので、保存していません。")}
      <button onclick={() => save(true)}>{tr("上書きする")}</button>
      <button disabled={saving} onclick={reread}>{tr("読み直す（この変更は捨てる）")}</button>
    </p>
  {:else if external}
    <p class="warn">
      {tr("ほかで書き換えられました（このタブには保存していない変更があります）。")}
      <button disabled={saving} onclick={reread}>{tr("読み直す（この変更は捨てる）")}</button>
      <button onclick={() => (external = false)}>{tr("このまま編集する")}</button>
    </p>
  {/if}
  {#if error}<p class="error">{error}</p>{/if}
  <div class="editor-area">
    <div class="editor" bind:this={host}></div>
    {#if fileFind}
      <FindBar
        bind:this={findBar}
        query={fileFind}
        results={findState}
        onfind={onFind}
        onreplace={readOnly ? undefined : onReplace}
        onclose={closeFind}
        placeholder={tr("ファイルの中を検索")}
      />
    {/if}
  </div>
</div>

<style>
  .file {
    position: absolute;
    inset: 0;
    display: grid;
    grid-template-rows: auto auto auto 1fr;
    background: var(--term-bg);
    color: var(--ink-text);
  }
  /* 区画が狭いときは、ボタンの並びを次の行に回す（1 行に詰めると、右端のボタンが切れてパスも見えなくなる） */
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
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
  .dirty {
    flex: none;
    color: var(--ink-warn);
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
    justify-content: flex-end;
    gap: 4px 8px;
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
  .warn,
  .error {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin: 0;
    padding: 4px 8px;
    font-size: 12px;
  }
  .warn {
    background: var(--ink-warn-bg);
    color: var(--ink-warn);
  }
  .error {
    background: var(--ink-danger-bg);
    color: var(--ink-danger);
  }
  /* 残りの高さを使う（警告の行が出ていないときも 1fr の行に置く）。検索のバーを右上に重ねる */
  .editor-area {
    grid-row: 4;
    position: relative;
    display: grid;
    grid-template-rows: minmax(0, 1fr);
    min-height: 0;
  }
  .editor {
    min-height: 0;
    overflow: hidden;
  }
</style>
