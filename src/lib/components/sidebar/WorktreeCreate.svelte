<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import { onMount, untrack } from "svelte";
  import { AGENT_CLIS, AGENT_NAMES, type AgentCli } from "$lib/domain/agent";
  import {
    baseChoices,
    baseError,
    baseOptions,
    branchNameError,
    breaksCommand,
    requestError,
    trimInput,
    branchSource,
    defaultWorktreePath,
    normalizeWorktreePath,
    worktreePathError,
    type WorktreeRequest,
  } from "$lib/domain/worktree";
  import { baseName, currentWorktree, type Repo } from "$lib/state/repos.svelte";

  interface Props {
    repo: Repo;
    /** 最初に入れておく branch 名（一覧の右クリックから開いたとき）。空なら新しい branch を打つ */
    initialBranch: string;
    /** remote の欄から開いたときの、remote 名つきの名前（`fork/topic`）。追跡するときはこれを優先する */
    initialRemote: string | null;
    /** 頼む CLI の初期値（最後に選んだもの） */
    agentCli: AgentCli;
    onsubmit: (request: WorktreeRequest, cli: AgentCli) => void;
    onclose: () => void;
  }
  let { repo, initialBranch, initialRemote, agentCli, onsubmit, onclose }: Props = $props();

  let dialog: HTMLDialogElement;
  let branchInput: HTMLInputElement;
  let branch = $state(untrack(() => initialBranch));
  /**
   * 作成元をすぐ選べるもの（既定のブランチと、選んでいる worktree の branch。どちらも完全な ref 名で入れる）。
   * 作成元の既定は選んでいる worktree の branch。detached ならそのコミット（CLI はメインの worktree で動かすので、
   * HEAD と書くとメインの worktree の HEAD になってしまう）
   */
  const quickBases = untrack(() =>
    baseChoices(repo.status?.kind === "repo" ? repo.status.default_branch : null, currentWorktree(repo)),
  );
  let base = $state(quickBases.find((b) => b.kind === "current")?.value ?? quickBases[0]?.value ?? "HEAD");
  /** ほかの worktree の場所（作る場所の既定を、その置き場所に合わせる） */
  const others = untrack(() =>
    repo.status?.kind === "repo" ? repo.status.worktrees.filter((w) => !w.is_main && !w.bare).map((w) => w.path) : [],
  );
  let path = $state(untrack(() => defaultWorktreePath(repo.path, initialBranch, others)));
  /** 作る場所を打ち直した（それまでは branch 名に合わせて変える） */
  let pathEdited = $state(false);
  let cli = $state<AgentCli>(untrack(() => agentCli));
  let note = $state("");
  let error = $state("");

  const status = $derived(repo.status?.kind === "repo" ? repo.status : null);
  /** branch の候補: worktree で使っていない手元の branch と、remote にだけある branch */
  const branchOptions = $derived([
    ...new Set([
      ...(status?.branches.filter((b) => !b.worktree).map((b) => b.name) ?? []),
      ...(status?.remote_branches.map((rb) => rb.branch) ?? []),
    ]),
  ]);
  /** 作成元の候補: 手元の branch と remote の branch（完全な ref 名で入る。コミットは候補に出さず、入力欄に直接書く） */
  const bases = $derived(baseOptions(repo.status));
  const source = $derived(branchSource(repo.status, trimInput(branch), trimInput(base), initialRemote));

  onMount(() => {
    dialog.showModal();
    branchInput.focus();
    branchInput.select();
  });

  function onBranchInput() {
    if (!pathEdited) path = defaultWorktreePath(repo.path, branch, others);
  }

  function submit(e: SubmitEvent) {
    e.preventDefault();
    const name = trimInput(branch);
    const where = normalizeWorktreePath(path);
    const problem =
      (breaksCommand(branch) ? tr("branch 名に使えない文字や形が含まれています。") : null) ??
      branchNameError(name) ??
      (typeof source === "string" ? source : null) ??
      (typeof source !== "string" && source.kind === "new" ? baseError(base) : null) ??
      // 前後の空白や続いた / をそろえる前の入力でも確かめる（末尾の区切りを除いてから確かめると見逃すため）
      (breaksCommand(path) ? tr("作る場所に \\ や制御文字は使えません。") : null) ??
      worktreePathError(where) ??
      (status?.worktrees.some((w) => normalizeWorktreePath(w.path) === where)
        ? tr("そこにはもう worktree があります。")
        : null);
    if (problem || typeof source === "string") {
      error = problem ?? "";
      return;
    }
    const request = { repoPath: repo.path, path: where, branch: name, source, note };
    const unsafe = requestError(request);
    if (unsafe) {
      error = unsafe;
      return;
    }
    onsubmit(request, cli);
    dialog.close();
  }
</script>

<dialog bind:this={dialog} aria-labelledby="worktree-heading" {onclose}>
  <form onsubmit={submit}>
    <header>
      <h2 id="worktree-heading">{tr("worktree を作る")}</h2>
      <span title={repo.path}>{baseName(repo.path)}</span>
    </header>
    <p class="lead">
      {tr(
        "作成と環境構築（依存のインストールなど）を AI に頼みます。メインの worktree の新しいターミナルで CLI を起動し、依頼文を渡します。リポジトリに作成スクリプトや手順書があれば、それに従うよう頼みます。",
      )}
    </p>
    <div class="fields">
      <label>
        branch
        <input
          bind:this={branchInput}
          bind:value={branch}
          oninput={onBranchInput}
          list="worktree-branches"
          placeholder="feat/new-thing"
          spellcheck="false"
        />
        <datalist id="worktree-branches">
          {#each branchOptions as name (name)}<option value={name}></option>{/each}
        </datalist>
        <span class="hint">
          {#if typeof source === "string"}
            {source}
          {:else if source.kind === "existing"}
            {tr("手元にある branch を使います")}
          {:else if source.kind === "track"}
            {tr("{0} を追跡する branch を作ります", source.remote)}
          {:else}
            {tr("新しい branch を作ります")}
          {/if}
        </span>
      </label>
      {#if typeof source !== "string" && source.kind === "new"}
        <label>
          {tr("作成元（branch またはコミット）")}
          <input bind:value={base} list="worktree-bases" spellcheck="false" />
          <datalist id="worktree-bases">
            {#each bases as b (b.value)}<option value={b.value} label={b.label}></option>{/each}
          </datalist>
          <span class="quick">
            {#each quickBases as b (b.value)}
              <button
                type="button"
                class:on={trimInput(base) === b.value}
                aria-pressed={trimInput(base) === b.value}
                title={`${b.kind === "default" ? tr("既定のブランチ") : tr("選んでいる worktree の branch")}: ${b.value}`}
                onclick={() => (base = b.value)}
              >
                {b.label}
              </button>
            {/each}
          </span>
        </label>
      {/if}
      <label>
        {tr("作る場所")}
        <input bind:value={path} oninput={() => (pathEdited = true)} spellcheck="false" />
      </label>
      <label>
        {tr("頼む CLI")}
        <select bind:value={cli}>
          {#each AGENT_CLIS as c (c)}<option value={c}>{AGENT_NAMES[c]}</option>{/each}
        </select>
      </label>
      <label>
        {tr("追加の指示（任意）")}
        <textarea rows="3" bind:value={note} placeholder={tr("例: DB は worktree ごとに別の名前で作る")}></textarea>
      </label>
    </div>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <footer>
      <span class="spacer"></span>
      <button type="button" onclick={() => dialog.close()}>{tr("キャンセル")}</button>
      <button type="submit" class="save">{tr("AI に頼む")}</button>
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
    width: min(560px, calc(100% - 32px));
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
  input,
  select,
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
    font-family: var(--font);
  }
  .hint {
    color: var(--muted);
    font-size: 11px;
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
