<script lang="ts">
  import { tr } from "$lib/i18n/i18n.svelte";
  import { CHIEF_DEST, lineLabel, reviewRequest, type AgentCli } from "$lib/domain/agent";
  import { joinPath } from "$lib/domain/paths";
  import { agentTargets, sendToAgent } from "$lib/state/agentRequests";
  import { askText } from "$lib/state/confirm.svelte";
  import type { ReviewDraft, Repos } from "$lib/state/repos.svelte";

  interface Props {
    repos: Repos;
    repoId: number;
    /** worktree のパス */
    worktree: string;
    /** エージェントに頼むときに起動する CLI（最後に選んだもの） */
    agentCli: AgentCli;
    onagentcli: (cli: AgentCli) => void;
  }
  let { repos, repoId, worktree, agentCli, onagentcli }: Props = $props();

  const drafts = $derived(repos.reviews.list(repoId, worktree));
  /** 最後にまとめて送った指示（届かなかったときに、ためた状態に戻せるように） */
  const sent = $derived(repos.reviews.sentList(repoId, worktree));
  const prefs = $derived({ agentCli, setAgentCli: onagentcli });
  const targets = $derived(agentTargets(repos, prefs, repoId, worktree, false));
  /** 自分で選んだ送り先（worktree ごとに覚える）。選んでいなければ、候補の最初に選ぶものに従う */
  const chosen = $derived(repos.reviews.destOf(repoId, worktree));
  /**
   * 選んだ送り先（ターミナル）が閉じてなくなった。勝手に別の送り先（新しく起動するものなど）に替えて送らないよう、
   * 選び直すまで送れなくする
   */
  const lost = $derived(chosen !== null && !targets.options.some((o) => o.value === chosen));
  const dest = $derived(chosen !== null && !lost ? chosen : targets.initial);
  const starts = $derived(dest.startsWith("new:"));

  /**
   * ためた指示をまとめて 1 つの依頼にして送る。送れたら、ためたものを「送ったもの」に移す（シェルが開けなかったなどで
   * 届かなかったときに戻せるように）
   */
  function sendAll() {
    if (drafts.length === 0 || lost) return;
    // 別の worktree のターミナルに貼ると、そちらに移ってこの部品の対象も変わるので、送る前のものを使う
    const from = { repoId, worktree };
    // 指示を書いたときと今とでディストリビューションが違えば送らない（WSL の既定を切り替えたときに、別の
    // ディストリビューションの CLI にファイルの中身を渡さないように）
    const repo = repos.find(repoId);
    const now = repo ? repos.distroName(repoId) : null;
    const distro = drafts[0].distro;
    if (drafts.some((d) => d.distro !== distro) || (distro && now && now !== distro)) {
      repos.notify(tr("指示をためた後にディストリビューションが変わったので、送りませんでした"), true);
      return;
    }
    if (sendToAgent(repos, prefs, repoId, worktree, reviewRequest(drafts), dest, distro)) {
      repos.reviews.markSent(from.repoId, from.worktree);
    }
  }

  async function edit(d: ReviewDraft) {
    const text = await askText(
      tr("{0} への指示（空にすると取り消す。Ctrl+Enter で保存）", lineLabel(d.ref)),
      d.comment,
      {
        ok: tr("保存"),
        multiline: true,
      },
    );
    if (text !== null) repos.reviews.update(d.id, text);
  }

  /**
   * 指示を書いた場所を開く（HEAD の側の行は作業中のファイルにないので、ファイルだけを開く。名前を変えたファイルは、
   * 変えた後のパスで開く）
   */
  function open(d: ReviewDraft) {
    const path = d.ref.workPath ?? d.ref.path;
    // worktree の外のファイル（絶対パスで開いたもの）は、そのまま開く
    const abs = path.startsWith("/") ? path : joinPath(worktree, path);
    repos.openFile(abs, d.ref.side === "work" ? d.ref.from : null, false, repoId);
  }
</script>

{#if sent.length > 0}
  <div class="sent">
    <button
      class="text"
      title={tr("送った指示が届かなかったときは、ためた状態に戻して送り直せます")}
      onclick={() => repos.reviews.restoreSent(repoId, worktree)}
    >
      {tr("送った {0} 件の指示を戻す", sent.length)}
    </button>
    <button
      class="text"
      title={tr("閉じる")}
      aria-label={tr("閉じる")}
      onclick={() => repos.reviews.forgetSent(repoId, worktree)}
    >
      ×
    </button>
  </div>
{/if}
{#if drafts.length > 0}
  <section class="drafts" aria-label={tr("ためた指示")}>
    <div class="head">
      <span class="title">{tr("ためた指示 {0} 件", drafts.length)}</span>
      <button
        class="text"
        title={tr("ためた指示をすべて取り消す")}
        onclick={() => repos.reviews.clear(repoId, worktree)}
      >
        {tr("すべて取り消す")}
      </button>
    </div>
    <ul>
      {#each drafts as d (d.id)}
        <li>
          <button class="where" title={tr("{0} を開く", lineLabel(d.ref))} onclick={() => open(d)}>
            {lineLabel(d.ref)}
          </button>
          <button class="comment" title={tr("直す: {0}", d.comment)} onclick={() => void edit(d)}>{d.comment}</button>
          <button
            class="remove"
            title={tr("取り消す")}
            aria-label={tr("取り消す")}
            onclick={() => repos.reviews.remove(d.id)}
          >
            ×
          </button>
        </li>
      {/each}
    </ul>
    <div class="send">
      <select
        value={lost ? "" : dest}
        title={tr("送り先")}
        onchange={(e) => repos.reviews.chooseDest(repoId, worktree, e.currentTarget.value)}
      >
        {#if lost}<option value="" disabled>{tr("選んだターミナルが閉じました。選び直してください")}</option>{/if}
        {#each targets.options as o (o.value)}<option value={o.value}>{o.label}</option>{/each}
      </select>
      <button
        class="go"
        disabled={lost}
        title={dest === CHIEF_DEST
          ? tr("ためた指示をまとめてチーフに渡します（チーフが指示を待っていれば、そのまま送ります）")
          : starts
            ? tr("新しいターミナルでエージェントを起動し、ためた指示をまとめて渡します")
            : tr("ためた指示をまとめて入力欄に貼ります（Enter は押しません）")}
        onclick={sendAll}
      >
        {tr("まとめて送る")}
      </button>
    </div>
  </section>
{/if}

<style>
  .sent {
    display: flex;
    align-items: center;
    gap: 4px;
    margin: 0 8px 4px 12px;
    color: var(--muted);
    font-size: 11px;
  }
  .sent button {
    border: none;
    background: transparent;
    color: inherit;
    font-size: 11px;
  }
  .sent button:hover {
    color: var(--text);
    text-decoration: underline;
  }
  .drafts {
    margin: 0 8px 6px 12px;
    padding: 4px 6px;
    border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--border));
    border-radius: 8px;
    background: var(--panel);
    font-size: 12px;
  }
  .head,
  .send {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
  }
  .title {
    flex: 1;
    font-weight: 600;
  }
  ul {
    max-height: 30vh;
    margin: 4px 0;
    padding: 0;
    overflow-y: auto;
    list-style: none;
  }
  li {
    display: flex;
    align-items: baseline;
    gap: 6px;
    min-width: 0;
  }
  li button {
    border: none;
    background: transparent;
    color: inherit;
    font-size: 12px;
    text-align: left;
  }
  .where {
    flex: none;
    max-width: 45%;
    overflow: hidden;
    color: var(--muted);
    font-family: var(--mono);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .comment {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .where:hover,
  .comment:hover {
    text-decoration: underline;
  }
  .remove {
    flex: none;
    color: var(--muted);
  }
  select {
    flex: 1 1 120px;
    min-width: 0;
    font-size: 12px;
  }
  .text,
  .go {
    flex: none;
    padding: 0 8px;
    font-size: 12px;
  }
  .go {
    border-color: var(--accent);
    color: var(--accent);
  }
</style>
