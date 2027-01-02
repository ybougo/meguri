<script lang="ts">
  import Spinner from "$lib/components/common/Spinner.svelte";
  import { tr } from "$lib/i18n/i18n.svelte";
  import { untrack } from "svelte";
  import { answerConfirm, confirmRequest } from "$lib/state/confirm.svelte";

  let dialog: HTMLDialogElement;
  let okButton = $state<HTMLButtonElement>();
  let cancelButton = $state<HTMLButtonElement>();
  let inputEl = $state<HTMLInputElement | HTMLTextAreaElement>();
  const request = $derived(confirmRequest());

  $effect(() => {
    if (request) {
      if (!dialog.open) dialog.showModal();
      // 入力した文字は追わない（打つたびに全体を選び直さないように）
      const withInput = untrack(() => request.input !== null);
      if (withInput) {
        // 入れておいた文字はそのまま使うか、打ち直せるよう全体を選んでおく
        inputEl?.focus();
        inputEl?.select();
      } else {
        // 元に戻せない操作は、Enter で進まないよう最初のフォーカスをキャンセルに置く
        (request.danger ? cancelButton : okButton)?.focus();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  });
</script>

<!-- Esc（cancel）と、閉じたときに答えていなければキャンセルにする。close は後から届くので、その間に次の確認を
     出していたら（開き直していたら）それは答えない -->
<!-- ボタンの上で押し続けた Enter・Space のキーリピートでは進めない（一覧の項目で Enter・Space を押して確認を
     出したとき、読む前に進まないように。Space は keydown を止めると、離したときにボタンが押されない）。
     入力欄の中のキーリピートはそのまま -->
<dialog
  bind:this={dialog}
  onclose={() => !dialog.open && answerConfirm(false)}
  onkeydown={(e) =>
    (e.key === "Enter" || e.key === " ") && e.repeat && e.target instanceof HTMLButtonElement && e.preventDefault()}
  aria-labelledby="confirm-message"
  aria-describedby={request && request.points.length > 0 ? "confirm-points" : undefined}
>
  {#if request}
    <p id="confirm-message">{request.message}</p>
    {#if request.points.length > 0}
      <ul class="points" id="confirm-points">
        {#each request.points as item, i (i)}<li>{item}</li>{/each}
      </ul>
    {/if}
    {#if request.details.length > 0}
      <ul class="details">
        {#each request.details as item, i (i)}<li>{item}</li>{/each}
      </ul>
    {/if}
    {#if request.input !== null}
      <form
        onsubmit={(e) => {
          e.preventDefault();
          answerConfirm(true);
        }}
      >
        {#if request.inputLabel}<label class="input-label" for="confirm-input">{request.inputLabel}</label>{/if}
        {#if request.multiline}
          <!-- Enter は改行。Ctrl+Enter で進める（IME の変換を確定する Enter では進めない） -->
          <textarea
            bind:this={inputEl}
            bind:value={request.input}
            id="confirm-input"
            rows="4"
            placeholder={request.placeholder}
            aria-labelledby={request.inputLabel ? undefined : "confirm-message"}
            onkeydown={(e) => {
              if (e.key === "Enter" && e.ctrlKey && !e.isComposing) {
                e.preventDefault();
                answerConfirm(true);
              }
            }}></textarea>
        {:else}
          <input
            bind:this={inputEl}
            bind:value={request.input}
            id="confirm-input"
            placeholder={request.placeholder}
            aria-labelledby={request.inputLabel ? undefined : "confirm-message"}
          />
        {/if}
      </form>
    {/if}
    {#if request.choices}
      <div class="choices" role="radiogroup" aria-label={request.choices.label}>
        <span>{request.choices.label}</span>
        {#each request.choices.options as option (option)}
          <button
            role="radio"
            aria-checked={option === request.choices.value}
            class:on={option === request.choices.value}
            onclick={() => request.choices && (request.choices.value = option)}
          >
            {request.choices.labels?.[option] ?? option}
          </button>
        {/each}
      </div>
    {/if}
    <footer>
      <button bind:this={cancelButton} onclick={() => answerConfirm(false)}>{tr("キャンセル")}</button>
      {#if request.alt}<button class="alt" onclick={() => answerConfirm(false, true)}>{request.alt}</button>{/if}
      <button
        bind:this={okButton}
        class="ok"
        class:danger={request.danger}
        disabled={request.waiting}
        title={request.waiting ? tr("対象の状態を調べています") : undefined}
        onclick={() => answerConfirm(true)}
      >
        {#if request.waiting}<Spinner /> {tr("調べています…")}{:else}{request.ok}{/if}
      </button>
    </footer>
  {/if}
</dialog>

<style>
  dialog {
    width: min(440px, calc(100% - 32px));
    padding: 20px 20px 16px;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--panel);
    color: var(--text);
    box-shadow: 0 20px 48px var(--shadow);
  }
  dialog[open] {
    animation: rise 0.14s ease-out;
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 35%);
    backdrop-filter: blur(2px);
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(6px) scale(0.98);
    }
  }
  p {
    margin: 0 0 20px;
    line-height: 1.65;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .input-label {
    display: block;
    margin: -8px 0 6px;
    font-size: 0.9em;
    color: var(--muted);
  }
  .input-label + input,
  .input-label + textarea {
    margin-top: 0;
  }
  input,
  textarea {
    box-sizing: border-box;
    width: 100%;
    margin: -8px 0 20px;
  }
  /* 全体の input と同じ枠と余白にする（textarea には全体の指定がない） */
  textarea {
    padding: 6px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--panel);
    color: inherit;
    font: inherit;
    resize: vertical;
  }
  textarea::placeholder {
    color: color-mix(in srgb, var(--muted) 80%, transparent);
  }
  textarea:focus {
    border-color: var(--accent);
    outline: none;
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent);
  }
  /* 一覧（破棄するファイルなど）。多いときは枠の中でスクロールする */
  .details {
    max-height: 160px;
    margin: -8px 0 20px;
    padding: 6px 10px;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    font-family: var(--mono);
    font-size: 12px;
    line-height: 1.6;
    list-style: none;
  }
  /* 空白の数だけが違う名前も見分けられるよう、空白はそのまま出す */
  .points {
    margin: -12px 0 20px;
    padding-left: 1.4em;
    line-height: 1.65;
  }
  .details li {
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  .choices {
    display: flex;
    align-items: center;
    gap: 4px;
    margin: -8px 0 20px;
  }
  .choices span {
    margin-right: 6px;
    color: var(--muted);
  }
  .choices button {
    min-width: 0;
    padding: 3px 10px;
  }
  /* 選んだものは色だけで示す（太字にすると文字の幅が変わり、ボタンの大きさが変わって見えるため） */
  .choices button.on {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 14%, var(--panel));
    color: var(--accent);
  }
  footer {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
  button {
    min-width: 88px;
    padding: 5px 14px;
  }
  .alt {
    border-color: var(--danger);
    color: var(--danger);
  }
  .ok {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--accent-text);
    font-weight: 600;
  }
  .ok:hover:not(:disabled) {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 85%, var(--text));
  }
  .ok.danger {
    border-color: var(--danger);
    background: var(--danger);
    color: var(--on-status);
  }
  .ok.danger:hover:not(:disabled) {
    border-color: var(--danger);
    background: color-mix(in srgb, var(--danger) 85%, var(--text));
  }
</style>
