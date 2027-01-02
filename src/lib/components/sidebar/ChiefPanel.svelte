<script lang="ts">
  import { AGENT_CLIS, AGENT_NAMES, type AgentCli } from "$lib/domain/agent";
  import { roleLabel } from "$lib/domain/chief";
  import { tr } from "$lib/i18n/i18n.svelte";
  import { askConfirm } from "$lib/state/confirm.svelte";
  import { isUnseen, type ChiefRequest, type ChiefWorker, type Repo, type Repos } from "$lib/state/repos.svelte";
  import { retryTitle, workerMark, workerNeed, workerPlace } from "$lib/state/chiefLabels";
  import PlanActions from "$lib/components/document/PlanActions.svelte";

  interface Props {
    repos: Repos;
    repo: Repo;
    /** チーフを起動する CLI（最後に選んだもの） */
    agentCli: AgentCli;
    onagentcli: (cli: AgentCli) => void;
  }
  let { repos, repo, agentCli, onagentcli }: Props = $props();

  const chief = $derived(repos.chiefs.current);
  const running = $derived(repos.chiefTerm() !== undefined);
  const held = $derived(repos.heldNotice());
  /** 止まっているチーフの、前の会話の続きを開ける */
  const resumable = $derived(repos.resumesChief());
  /** 終わっていない依頼は、外すと報告を受け取れなくなるので確かめる */
  async function dismiss(request: ChiefRequest) {
    const active =
      request.plan !== null || request.workers.some((w) => w.phase === "running" || w.phase === "preparing");
    const question = tr(
      "「{0}」を一覧から外しますか？\n担当のターミナルは動いたまま残りますが、報告は受け取れなくなります。",
      request.title,
    );
    if (!active || (await askConfirm(question, { ok: tr("外す") }))) repos.dismissRequest(request.key);
  }

  async function discardPrevious() {
    const question = tr("前のチーフの依頼と報告の記録を消しますか？元に戻せません。");
    if (await askConfirm(question, { ok: tr("消す"), danger: true })) await repos.discardPrevious();
  }

  function ended(worker: ChiefWorker): boolean {
    return repos.workerTerm(worker)?.exited ?? true;
  }

  function open(request: ChiefRequest) {
    repos.openRequest(repo.id, request.key, request.title);
  }
</script>

<div class="chief-panel">
  {#if repos.chiefs.previous}
    <section class="start">
      <p>{tr("前のチーフの依頼を、まだ読み込んでいません。")}</p>
      <div class="actions">
        <button onclick={() => void repos.loadPrevious()}>{tr("読み込む")}</button>
        <button onclick={discardPrevious}>{tr("消して新しく始める")}</button>
      </div>
    </section>
  {:else if !chief || !running}
    <section class="start">
      <p>
        {chief && (resumable || chief.requests.length > 0)
          ? resumable
            ? tr("チーフは止まっています。前の会話の続きから始めるか、新しいチーフに今の依頼を引き継げます。")
            : tr("チーフは止まっています。新しいチーフに今の依頼を引き継げます。")
          : tr("チーフに目的を伝えると、作業を分けた案を出します。承認すると、担当がそれぞれの worktree で進めます。")}
      </p>
      {#if chief && resumable}
        <div class="actions">
          <button class="primary" onclick={() => void repos.startChief(repo.id, chief.cli)}>
            {tr("前のチーフを続ける（{0}）", AGENT_NAMES[chief.cli])}
          </button>
        </div>
      {/if}
      <div class="actions">
        <select
          value={agentCli}
          title={tr("チーフの CLI")}
          onchange={(e) => {
            const cli = AGENT_CLIS.find((c) => c === e.currentTarget.value);
            if (cli) onagentcli(cli);
          }}
        >
          {#each AGENT_CLIS as cli (cli)}<option value={cli}>{AGENT_NAMES[cli]}</option>{/each}
        </select>
        <button class:primary={!resumable} onclick={() => void repos.startChief(repo.id, agentCli, "", null, true)}>
          {chief?.requests.length ? tr("新しいチーフに引き継ぐ") : tr("チーフを起動する")}
        </button>
      </div>
    </section>
  {:else}
    <div class="actions top">
      <button class="primary" onclick={() => repos.sayToChief("")}>
        {tr("チーフと話す（{0}）", AGENT_NAMES[chief.cli])}
      </button>
      {#if chief.unread > 0}
        <button
          title={tr("チーフがまだ読んでいない知らせ {0} 件を読み、まとめるよう頼みます", chief.unread)}
          onclick={() => repos.collectReports()}
        >
          {tr("結果をまとめる")}<span class="count">{chief.unread}</span>
        </button>
      {/if}
    </div>
  {/if}
  {#if held}<p class="none">{held}</p>{/if}
  {#if chief?.error}<p class="error">{tr("チーフの知らせを受け取れません: {0}", chief.error)}</p>{/if}

  {#if chief}
    {#each chief.requests as request (request.key)}
      <section class="request">
        <header>
          <h3>
            <button
              class="open"
              title={tr("{0}\n押すと全文を開きます", request.goal || request.title)}
              onclick={() => open(request)}
            >
              {request.title}
            </button>
          </h3>
          <button
            class="text"
            title={tr("一覧から外す")}
            aria-label={tr("一覧から外す")}
            onclick={() => dismiss(request)}
          >
            ×
          </button>
        </header>

        {#if request.question !== null}
          <div class="ask">
            <strong>{tr("判断待ち")}</strong>
            <p class="report">{request.question}</p>
            <button onclick={() => repos.answerQuestion(request.key)}>{tr("チーフに答える")}</button>
          </div>
        {/if}

        {#if request.plan}
          {@const plan = request.plan}
          <div class="ask">
            <strong>{tr("作業案の確認")}</strong>
            {#each plan.workers as w (w.name)}
              <div class="planned" title={w.worktree}>
                <b>{w.name}</b>
                <span class="tag">{roleLabel(w.role)}</span>
                <span class="tag">{AGENT_NAMES[w.cli ?? chief.cli]}</span>
                <span class="path">{workerPlace(repos, w)}</span>
              </div>
            {/each}
            <button class="open more" onclick={() => open(request)}>{tr("依頼文の全文を開く")}</button>
            <PlanActions {repos} {request} />
          </div>
        {/if}

        {#each request.workers as w (w.seq)}
          {@const mark = workerMark(repos, w)}
          {@const need = workerNeed(repos, w)}
          {@const report = w.runs.flatMap((r) => r.reports).at(-1)}
          <div class="worker" class:unseen={isUnseen(w)}>
            <button class="go" title={tr("{0}\n押すと全文を開きます", w.worktree)} onclick={() => open(request)}>
              <span class="state {mark.kind}">{mark.label}</span>
              <b>{w.name}</b>
              <span class="tag">{roleLabel(w.role)}</span>
              {#if isUnseen(w)}<span class="dot" title={tr("まだ見ていません")}></span>{/if}
              <span class="path">{workerPlace(repos, w)}</span>
              {#if report}<span class="excerpt">{report.text}</span>{/if}
            </button>
            {#if need}
              <button title={need} onclick={() => repos.answerWorker(request.key, w.name)}>
                {tr("ターミナルで答える")}
              </button>
            {/if}
            {#if w.problem}<p class="error">{w.problem}</p>{/if}
            {#if repos.canRetry(w)}
              <button title={retryTitle(repos, w)} onclick={() => void repos.retryWorker(request.key, w.name)}>
                {tr("もう一度動かす")}
              </button>
            {/if}
            {#if w.queued.length > 0}
              <div class="queued">
                <span>{tr("渡していない追加の指示 {0} 件", w.queued.length)}</span>
                <button
                  title={ended(w)
                    ? tr("担当を起動し直して渡します")
                    : tr("担当の入力欄に貼ります（Enter は押しません）")}
                  onclick={() => void repos.pasteQueued(request.key, w.name)}
                >
                  {ended(w) ? tr("起動して渡す") : tr("貼る")}
                </button>
              </div>
            {/if}
          </div>
        {/each}

        {#if request.summary !== null}
          <strong>
            {tr("まとめ")}{#if !request.seen}<span class="dot" title={tr("まだ見ていません")}></span>{/if}
          </strong>
          <button class="open excerpt" title={tr("押すと全文を開きます")} onclick={() => open(request)}>
            {request.summary}
          </button>
        {/if}
      </section>
    {:else}
      {#if running}<p class="none">{tr("依頼はまだありません。チーフに目的や期待する結果を伝えてください。")}</p>{/if}
    {/each}
    <details class="settings">
      <summary>{tr("チーフの設定")}</summary>
      <p class="none">{tr("起動したときにチーフに渡した指示文です。")}</p>
      <pre class="guide">{chief.guide}</pre>
    </details>
  {/if}
</div>

<style>
  .chief-panel {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 8px;
    min-height: 0;
    padding: 2px 8px 8px;
    overflow-y: auto;
    font-size: 12px;
  }
  p {
    margin: 0;
    line-height: 1.5;
  }
  .start,
  .request {
    display: flex;
    flex: none;
    flex-direction: column;
    gap: 6px;
    padding: 8px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--panel);
  }
  .actions {
    display: flex;
    flex: none;
    flex-wrap: wrap;
    gap: 6px;
  }
  .primary {
    border-color: var(--accent);
    color: var(--accent);
  }
  .count {
    margin-left: 4px;
    padding: 0 5px;
    border-radius: 8px;
    background: var(--accent);
    color: var(--accent-text);
    font-size: 10px;
    font-weight: 700;
  }
  header {
    display: flex;
    align-items: baseline;
    gap: 6px;
  }
  h3 {
    flex: 1;
    min-width: 0;
    margin: 0;
    font-size: 13px;
    overflow-wrap: anywhere;
  }
  .text {
    padding: 0 4px;
    border: none;
    background: transparent;
    color: var(--muted);
  }
  /* 利用者の答えを待っているもの */
  .ask {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    padding: 6px 8px;
    border-left: 3px solid var(--warn);
    background: color-mix(in srgb, var(--warn) 10%, transparent);
  }
  .report {
    max-width: 100%;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  /* 押すと右に全文を開く文 */
  .open {
    max-width: 100%;
    padding: 0;
    border: none;
    background: transparent;
    font: inherit;
    text-align: left;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .open:hover {
    text-decoration: underline;
  }
  .more {
    color: var(--accent);
  }
  .excerpt {
    display: -webkit-box;
    overflow: hidden;
    padding: 0 4px;
    color: var(--muted);
    line-height: 1.5;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }
  .planned {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 6px;
  }
  .tag {
    padding: 0 5px;
    border-radius: 6px;
    background: var(--sidebar-hover);
    color: var(--muted);
    font-size: 11px;
  }
  .path {
    color: var(--muted);
    font-family: var(--mono);
    font-size: 11px;
    overflow-wrap: anywhere;
  }
  .worker {
    padding-left: 6px;
    border-left: 3px solid transparent;
  }
  .worker.unseen {
    border-left-color: var(--accent);
  }
  .go {
    display: flex;
    flex-wrap: wrap;
    /* 大きさの違う文字の下端をそろえる */
    align-items: baseline;
    gap: 2px 6px;
    width: 100%;
    padding: 3px 4px;
    border: none;
    background: transparent;
    text-align: left;
  }
  .go .excerpt {
    flex-basis: 100%;
    padding: 0;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .go:hover {
    background: var(--sidebar-hover);
  }
  .state {
    flex: none;
    font-size: 11px;
    font-weight: 700;
  }
  .state.working {
    color: var(--accent);
  }
  .state.waiting {
    color: var(--warn);
  }
  .state.done {
    color: var(--ok);
  }
  .state.failed {
    color: var(--danger);
  }
  .dot {
    display: inline-block;
    width: 7px;
    height: 7px;
    margin-left: 4px;
    border-radius: 50%;
    background: var(--accent);
  }
  .none {
    color: var(--muted);
  }
  .queued {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--muted);
  }
  .error {
    color: var(--danger);
    overflow-wrap: anywhere;
  }
  .settings {
    flex: none;
    margin-top: auto;
  }
  .guide {
    max-height: 320px;
    margin: 6px 0 0;
    padding: 8px;
    overflow-y: auto;
    border-radius: 6px;
    background: var(--panel);
    font-family: inherit;
    line-height: 1.5;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
</style>
