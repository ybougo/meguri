<script lang="ts">
  import { tr } from "./i18n.svelte";
  import { EditorState, Text, type Extension } from "@codemirror/state";
  import { EditorView } from "@codemirror/view";
  import { onMount, untrack } from "svelte";
  import { revealLine, selectedLines, viewerExtensions } from "./editor";
  import AgentNote from "./AgentNote.svelte";
  import { lineNote, type AgentTargets, type LineRef } from "./agent";
  import { setOriginal } from "./changeGutter";
  import { coalesce, pollWhileActive } from "./poll.svelte";
  import { CONFLICT, fileMtime, gitHeadText, readTextFile, writeTextFile, type HeadRef } from "./files";

  interface Props {
    /** UNC で読むので、既定のディストリビューションでも名前を渡す */
    distro: string;
    /** WSL の絶対パス */
    path: string;
    /** 見出しに出すパス（worktree からの相対パス） */
    label: string;
    /** 開いたときに移る行（1 から） */
    line: number | null;
    oncopy: (text: string, what: string) => void;
    /** 保存していない変更があるかが変わった */
    ondirty: (dirty: boolean) => void;
    /** 差分を開く（worktree の中のファイルのとき） */
    ondiff?: () => void;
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
    onagent: (text: string, dest: string) => void;
  }
  let {
    distro,
    path,
    label,
    line,
    oncopy,
    ondirty,
    ondiff,
    active,
    head,
    onmissing,
    agentTargets,
    notePath,
    onagent,
  }: Props = $props();

  /** 選んでいる行。選んでいなければ null */
  let selection = $state<LineRef | null>(null);
  /** 指示を書いている行 */
  let noting = $state<LineRef | null>(null);

  function sendNote(comment: string, dest: string) {
    if (!noting) return;
    // 保存していない編集があると、行番号と中身がファイルと違うことがあるので、中身も添える
    onagent(lineNote({ ...noting, unsaved: dirty }, comment), dest);
    noting = null;
  }

  let host: HTMLDivElement;
  let view: EditorView | null = null;
  let extensions: Extension[] = [];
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
  let saving = false;
  /** HEAD の中身（HEAD にない・git の外なら null） */
  let original: Text | null = null;
  /** シンボリックリンクをたどって読んだときのリンク先（最終更新の確認と保存はこちらに対して行う） */
  let real: string | null = null;

  /** 変わった行の印を付け直す。リンクの HEAD の中身はリンクに書かれたパスなので、たどった中身とは比べない */
  function applyOriginal() {
    view?.dispatch({ effects: setOriginal.of(real === null ? original : null) });
  }

  /** HEAD の中身を読み、変わった行の印を付け直す */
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

  /** 中身を入れ替える（元に戻すの履歴も新しくする。スクロールの位置は残す） */
  function setDoc(text: string) {
    if (!view) return;
    const top = view.scrollDOM.scrollTop;
    view.setState(EditorState.create({ doc: text, extensions }));
    applyOriginal();
    view.scrollDOM.scrollTop = top;
    saved = view.state.doc;
  }

  /**
   * 読む。initial は開いたとき、manual は利用者が読み直しを選んだとき（保存していない変更は捨てる）、
   * auto はほかで書き換えられたのに気づいたとき（読んでいる間に編集・保存されていたら上書きせずに知らせる）
   */
  async function load(how: "initial" | "manual" | "auto") {
    const before = view?.state.doc;
    try {
      const f = await readTextFile(distro, path);
      if (how === "auto" && view && view.state.doc !== before) {
        // mtime は古いままにしておく（保存しようとすると、書き換えられていたことに気づける）
        external = true;
        return;
      }
      error = "";
      real = f.real;
      if (how === "initial") {
        readOnly = f.lossy;
        extensions = [
          ...viewerExtensions(path, {
            readOnly: f.lossy,
            changes: true,
            lineSeparator: f.text.includes("\r\n") ? "\r\n" : undefined,
            onSave: () => void save(),
          }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged && saved) setDirty(!u.state.doc.eq(saved));
            if (u.selectionSet || u.docChanged) {
              const lines = selectedLines(u.state);
              selection = lines && { path: notePath, side: "work", ...lines };
            }
          }),
        ];
        view = new EditorView({ parent: host, state: EditorState.create({ doc: f.text, extensions }) });
        saved = view.state.doc;
        applyOriginal();
        if (line) revealLine(view, line);
      } else {
        setDoc(f.text);
        note = tr("読み直しました {0}", new Date().toLocaleTimeString());
      }
      mtime = f.mtime;
      external = false;
      conflict = false;
      setDirty(false);
    } catch (e) {
      error = String(e);
      // Rust 側のエラーを判定するため、画面の表示言語に合わせて変えない
      if (how === "initial" && error.includes("開けません")) onmissing?.();
    }
  }

  /** 保存する。force でなければ、開いた後にほかで書き換えられていたときは書かない */
  async function save(force = false) {
    if (!view || readOnly || saving) return;
    saving = true;
    const doc = view.state.doc;
    try {
      // doc.toString() は常に LF でつなぐ。sliceDoc() は設定した改行コード（CRLF のファイルは CRLF）でつなぐ
      mtime = await writeTextFile(distro, real ?? path, view.state.sliceDoc(), force ? null : mtime);
      saved = doc;
      setDirty(!view.state.doc.eq(doc));
      external = false;
      conflict = false;
      error = "";
      note = tr("保存しました {0}", new Date().toLocaleTimeString());
    } catch (e) {
      if (String(e).includes(CONFLICT)) conflict = true;
      else error = String(e);
    } finally {
      saving = false;
    }
  }

  /** ほかで書き換えられたのに気づいたときの読み直し（2 秒ごとの確認と重なっても 1 本ずつ） */
  const autoLoad = coalesce(() => load("auto"));

  /** ほかで（ターミナルのエージェントが）書き換えたら読み直す。保存していない変更があるときは知らせるだけ */
  async function check() {
    if (document.visibilityState !== "visible" || !view || saving) return;
    const m = await fileMtime(distro, real ?? path).catch(() => null);
    if (m === null) error = tr("ファイルが見つかりません（消えたか、名前が変わりました）");
    else if (mtime !== null && m !== mtime) {
      if (dirty) external = true;
      else void autoLoad();
    }
  }

  onMount(() => {
    void load("initial");
    return () => {
      view?.destroy();
      view = null;
    };
  });

  pollWhileActive(
    () => active,
    () => void check(),
    2000,
  );

  // 同じファイルを開き直して行が変わったら、その行に移る
  $effect(() => {
    if (view && line) revealLine(view, line);
  });
</script>

<div class="file">
  <div class="head">
    <div class="bar">
      <span class="path" title={path}>{label}</span>
      {#if dirty}<span class="dirty" title={tr("保存していない変更があります（Ctrl+S で保存）")}>●</span>{/if}
      {#if readOnly}<span class="note">{tr("UTF-8 として読めない部分があるので編集できません")}</span>{/if}
      {#if note && !readOnly}<span class="note">{note}</span>{/if}
      <span class="spacer"></span>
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
      {#if ondiff}<button title={tr("HEAD との差分を開く")} onclick={ondiff}>{tr("差分")}</button>{/if}
      <button title={tr("パスをコピー")} onclick={() => oncopy(path, tr("パス"))}>{tr("コピー")}</button>
      <button
        title={dirty ? tr("読み直す（保存していない変更は捨てます）") : tr("読み直す")}
        onclick={() => load("manual")}
      >
        ↻
      </button>
    </div>
    {#if noting}<AgentNote
        target={noting}
        targets={agentTargets()}
        onsend={sendNote}
        oncancel={() => (noting = null)}
      />{/if}
  </div>
  {#if conflict}
    <p class="warn">
      {tr("開いた後にほかで書き換えられたので、保存していません。")}
      <button onclick={() => save(true)}>{tr("上書きする")}</button>
      <button onclick={() => load("manual")}>{tr("読み直す（この変更は捨てる）")}</button>
    </p>
  {:else if external}
    <p class="warn">
      {tr("ほかで書き換えられました（このタブには保存していない変更があります）。")}
      <button onclick={() => load("manual")}>{tr("読み直す（この変更は捨てる）")}</button>
      <button onclick={() => (external = false)}>{tr("このまま編集する")}</button>
    </p>
  {/if}
  {#if error}<p class="error">{error}</p>{/if}
  <div class="editor" bind:this={host}></div>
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
  .bar {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    padding: 3px 8px;
    border-bottom: 1px solid var(--ink-border);
    font-size: 12px;
  }
  .path {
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
    flex: none;
    color: var(--ink-muted);
  }
  .spacer {
    flex: 1;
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
  .editor {
    min-height: 0;
    overflow: hidden;
  }
</style>
