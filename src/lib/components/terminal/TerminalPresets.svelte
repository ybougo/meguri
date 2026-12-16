<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import { onMount, tick, untrack } from "svelte";
  import type { TerminalPreset } from "$lib/ipc/settings";
  import { isTerminalCommand } from "$lib/domain/settings";

  interface Props {
    repoName: string;
    repoPath: string;
    presets: TerminalPreset[];
    onsave: (presets: TerminalPreset[]) => void;
    onclose: () => void;
  }
  let { repoName, repoPath, presets, onsave, onclose }: Props = $props();

  let dialog: HTMLDialogElement;
  let nextId = 1;
  let rows = $state(untrack(() => presets.map((preset) => ({ ...preset, id: nextId++ }))));
  let error = $state("");

  onMount(() => {
    dialog.showModal();
    if (rows.length === 0) void addRow();
  });

  async function addRow() {
    const id = nextId++;
    rows.push({ id, name: "", command: "" });
    await tick();
    dialog.querySelector<HTMLInputElement>(`#preset-name-${id}`)?.focus();
  }

  function save(e: SubmitEvent) {
    e.preventDefault();
    const list: TerminalPreset[] = [];
    for (const { name, command } of rows) {
      if (!name.trim() && !command.trim()) continue;
      if (!name.trim() || !command.trim()) {
        error = tr("名前とコマンドを入力してください。");
        return;
      }
      if (!isTerminalCommand(command)) {
        error = tr("コマンドは改行や制御文字を含まない 1 行にしてください。");
        return;
      }
      list.push({ name: name.trim(), command });
    }
    onsave(list);
    dialog.close();
  }
</script>

<dialog bind:this={dialog} aria-labelledby="preset-heading" {onclose}>
  <form onsubmit={save}>
    <header>
      <h2 id="preset-heading">{tr("起動プリセット")}</h2>
      <span title={repoPath}>{repoName}</span>
    </header>
    <div class="rows">
      {#each rows as row (row.id)}
        <div class="row">
          <label>
            {tr("名前")}
            <input id="preset-name-{row.id}" bind:value={row.name} placeholder={tr("開発サーバー")} />
          </label>
          <label>
            {tr("コマンド")}
            <textarea rows="1" bind:value={row.command} placeholder="npm run dev" spellcheck="false"></textarea>
          </label>
          <button
            type="button"
            title={tr("このプリセットを削除")}
            aria-label={row.name ? tr("「{0}」を削除", row.name) : tr("このプリセットを削除")}
            onclick={() => (rows = rows.filter((item) => item.id !== row.id))}
          >
            ×
          </button>
        </div>
      {/each}
    </div>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <footer>
      <button type="button" onclick={addRow}>{tr("＋ 追加")}</button>
      <span class="spacer"></span>
      <button type="button" onclick={() => dialog.close()}>{tr("キャンセル")}</button>
      <button type="submit" class="save">{tr("保存")}</button>
    </footer>
  </form>
</dialog>

<style>
  dialog {
    width: min(600px, calc(100% - 32px));
    max-height: calc(100% - 32px);
    padding: 16px;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--panel);
    color: var(--text);
    box-shadow: 0 16px 40px var(--shadow);
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 20%);
  }
  header,
  footer {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  header {
    margin-bottom: 12px;
  }
  h2 {
    flex: none;
    margin: 0;
    font-size: 16px;
  }
  header span {
    overflow: hidden;
    color: var(--muted);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rows {
    display: grid;
    gap: 8px;
  }
  .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 2fr) auto;
    align-items: end;
    gap: 8px;
  }
  label {
    display: grid;
    gap: 2px;
    min-width: 0;
    color: var(--muted);
    font-size: 12px;
  }
  input,
  textarea {
    width: 100%;
    min-height: 30px;
    color: var(--text);
    font-size: 13px;
  }
  textarea {
    resize: vertical;
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--panel);
    font-family: var(--mono);
  }
  .row button {
    min-height: 30px;
    padding: 0 8px;
  }
  footer {
    margin-top: 16px;
  }
  .spacer {
    flex: 1;
  }
  .error {
    margin: 8px 0 0;
    color: var(--text);
  }
  .save {
    background: var(--accent);
    color: var(--accent-text);
  }
</style>
