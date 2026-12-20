<script lang="ts">
  import { onMount, type Snippet } from "svelte";

  interface Props {
    label: string;
    /** 選ばずに閉じた（Esc・外側を押した） */
    oncancel: () => void;
    /**
     * 入力欄・一覧・説明（入力欄・ul・.none・.foot・選んだ行の .sel の見た目はここでそろえる）。一覧のボタンは
     * tabindex="-1" にして、キーでの選択と確定は入力欄だけで行う（ボタンにフォーカスがあると、↑↓ やマウスで選んだ行と
     * Enter で開く行がずれるため。押したときもフォーカスは入力欄に残す）
     */
    children: Snippet;
  }
  let { label, oncancel, children }: Props = $props();

  let dialog: HTMLDialogElement;
  /** 開く前にフォーカスがあった所（選ばずに閉じたら戻す） */
  const previous = document.activeElement;

  /**
   * 選ばずに閉じる。先に dialog を閉じてから（モーダルの間は後ろの画面にフォーカスを置けない）、開く前にフォーカスが
   * あった所（ターミナル・エディタ）に戻す
   */
  function cancel() {
    dialog.close();
    oncancel();
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
  }

  /**
   * 一覧のボタンを押しても、フォーカスは入力欄に残す（ボタンにフォーカスが移ると、押して外へずらして取り消した後に、
   * 選んで見えている行と Enter で開く行がずれるため。押したものはクリックで開く）
   */
  function keepInputFocus(e: MouseEvent) {
    if (e.target instanceof Element && e.target.closest("li button")) e.preventDefault();
  }

  onMount(() => {
    // モーダルにして、Tab で後ろの画面にフォーカスが移らないようにする
    dialog.showModal();
    dialog.querySelector("input")?.focus();
  });
</script>

<!--
  ファイル・ターミナルを指定する一覧の枠。外側（背景）を押したら閉じる。Esc（cancel）は、一覧のボタンにフォーカスが
  あるときも閉じる
-->
<dialog
  bind:this={dialog}
  aria-label={label}
  oncancel={(e) => {
    e.preventDefault();
    cancel();
  }}
  onpointerdown={(e) => e.target === dialog && cancel()}
  onmousedown={keepInputFocus}
>
  <div class="box">{@render children()}</div>
</dialog>

<style>
  /* 画面全体を覆い（外側を押したら閉じる）、中の箱を上のほうに出す */
  dialog {
    width: 100vw;
    max-width: none;
    height: 100vh;
    max-height: none;
    margin: 0;
    padding: 10vh 0 0;
    border: none;
    background: transparent;
    color: var(--text);
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 20%);
  }
  .box {
    display: flex;
    flex-direction: column;
    width: min(760px, 90vw);
    max-height: 70vh;
    margin: 0 auto;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--panel);
    box-shadow: 0 16px 40px var(--shadow);
  }
  .box :global(input) {
    margin: 8px;
    padding: 6px 10px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg);
    color: var(--text);
    font-size: 14px;
  }
  .box :global(ul) {
    flex: 1;
    margin: 0;
    padding: 0 4px 4px;
    overflow-y: auto;
    list-style: none;
  }
  .box :global(li button) {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 3px 8px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--text);
    text-align: left;
    white-space: nowrap;
  }
  /* 選んでいる行は淡い色にする（差し色で塗ると、行の中の印が地と同じ色になって見えなくなる） */
  .box :global(li button.sel) {
    background: color-mix(in srgb, var(--accent) 22%, transparent);
    box-shadow: inset 2px 0 0 var(--accent);
  }
  .box :global(.none) {
    padding: 8px;
    color: var(--muted);
    font-size: 12px;
  }
  /*
   * 下の説明は、件数とキーの説明をまとまりごとに間を空けて並べる。Segoe UI・Yu Gothic UI は行の箱の中で上寄りに
   * 描かれるので、行の高さを文字の大きさにそろえてから 2px 下げ、キーの枠と真ん中をそろえる
   */
  .box :global(.foot) {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 14px;
    margin: 0;
    padding: 6px 10px 7px;
    border-top: 1px solid var(--border);
    color: var(--muted);
    font-size: 11px;
    line-height: 1;
  }
  .box :global(.foot > span) {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 18px;
    padding-top: 2px;
  }
  .box :global(.foot kbd),
  .box :global(.foot code) {
    display: inline-flex;
    align-items: center;
    box-sizing: border-box;
    height: 18px;
    margin-top: -2px;
    padding: 2px 5px 0;
    border: 1px solid var(--border);
    border-radius: 4px;
    background: var(--bg);
    font: 11px var(--mono);
    line-height: 1;
  }
</style>
