<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import { onMount, untrack } from "svelte";
  import {
    baseChoices,
    baseOptions,
    newBranchError,
    shortRef,
    startError,
    startRef,
    trimInput,
    type BaseChoice,
  } from "$lib/domain/worktree";
  import { baseName, worktreeLabel, type Repo } from "$lib/state/repos.svelte";

  interface Props {
    repo: Repo;
    /** 切り替える worktree（メインの worktree） */
    path: string;
    /** 最初に入れておく作成元（一覧の右クリックから開いたときの branch の完全な ref 名）。null なら既定のブランチ */
    initialStart: string | null;
    onsubmit: (name: string, start: string) => void;
    onclose: () => void;
  }
  let { repo, path, initialStart, onsubmit, onclose }: Props = $props();

  let dialog: HTMLDialogElement;
  let nameInput: HTMLInputElement;
  let name = $state("");
  /**
   * 作成元をすぐ選べるもの（既定のブランチと、切り替える worktree の branch。どちらも完全な ref 名で入れる。
   * 右クリックから開いたときは、その branch を先頭に足す）
   */
  const quickStarts = untrack((): BaseChoice[] => {
    const status = repo.status?.kind === "repo" ? repo.status : null;
    const target = status?.worktrees.find((w) => w.path === path) ?? null;
    const list = baseChoices(status?.default_branch ?? null, target);
    if (!initialStart || list.some((c) => c.value === initialStart)) return list;
    return [{ value: initialStart, label: shortRef(initialStart), kind: "current" }, ...list];
  });
  /** 作成元の既定は、右クリックした branch、なければ既定のブランチ（新しい作業は既定のブランチから始めることが多いため） */
  let start = $state(
    untrack(() => initialStart ?? quickStarts.find((b) => b.kind === "default")?.value ?? quickStarts[0]?.value ?? ""),
  );
  let error = $state("");

  const starts = $derived(baseOptions(repo.status));

  onMount(() => {
    dialog.showModal();
    nameInput.focus();
  });

  function titleOf(b: BaseChoice): string {
    if (b.value === initialStart) return b.value;
    return `${b.kind === "default" ? tr("既定のブランチ") : tr("メインの worktree の branch")}: ${b.value}`;
  }

  function submit(e: SubmitEvent) {
    e.preventDefault();
    const branch = trimInput(name);
    // ほかの操作の途中は git の操作を始めないので、閉じずに知らせる（閉じると入力を失うため）
    const problem =
      newBranchError(repo.status, branch) ??
      startError(start) ??
      (repo.busy ? tr("{0}の途中です。終わってからもう一度押してください。", repo.busy) : null);
    if (problem) {
      error = problem;
      return;
    }
    onsubmit(branch, startRef(repo.status, start));
    dialog.close();
  }
</script>

<dialog bind:this={dialog} aria-labelledby="branch-heading" {onclose}>
  <form onsubmit={submit}>
    <header>
      <h2 id="branch-heading">{tr("branch を作る")}</h2>
      <span title={path}>{baseName(repo.path)} › {worktreeLabel(repo, path)}</span>
    </header>
    <p class="lead">
      {tr(
        "作成元から新しい branch を作り、メインの worktree をそこに切り替えます。メインの worktree の未コミットの変更はそのまま持っていきます。",
      )}
    </p>
    <div class="fields">
      <label>
        branch
        <input bind:this={nameInput} bind:value={name} placeholder="feat/new-thing" spellcheck="false" />
      </label>
      <label>
        {tr("作成元（branch またはコミット）")}
        <input bind:value={start} list="branch-starts" spellcheck="false" />
        <datalist id="branch-starts">
          {#each starts as b (b.value)}<option value={b.value} label={b.label}></option>{/each}
        </datalist>
        <span class="quick">
          {#each quickStarts as b (b.value)}
            <button
              type="button"
              class:on={trimInput(start) === b.value}
              aria-pressed={trimInput(start) === b.value}
              title={titleOf(b)}
              onclick={() => (start = b.value)}
            >
              {b.label}
            </button>
          {/each}
        </span>
      </label>
    </div>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <footer>
      <span class="spacer"></span>
      <button type="button" onclick={() => dialog.close()}>{tr("キャンセル")}</button>
      <button type="submit" class="save">{tr("作って切り替える")}</button>
    </footer>
  </form>
</dialog>

<style>
  .quick {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .quick button {
    max-width: 100%;
    overflow: hidden;
    padding: 1px 8px;
    border-radius: 10px;
    font-family: var(--mono);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .quick button.on {
    border-color: var(--accent);
    color: var(--accent);
  }
  dialog {
    width: min(480px, calc(100% - 32px));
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
  .lead {
    margin: 8px 0 12px;
    color: var(--muted);
    font-size: 12px;
    line-height: 1.6;
  }
  .fields {
    display: grid;
    gap: 10px;
  }
  label {
    display: grid;
    gap: 2px;
    min-width: 0;
    color: var(--muted);
    font-size: 12px;
  }
  input {
    width: 100%;
    min-height: 30px;
    color: var(--text);
    font-size: 13px;
  }
  footer {
    margin-top: 16px;
  }
  .spacer {
    flex: 1;
  }
  .error {
    margin: 8px 0 0;
    color: var(--danger);
  }
  .save {
    background: var(--accent);
    color: var(--accent-text);
  }
</style>
