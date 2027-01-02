<script lang="ts">
  import { untrack } from "svelte";
  import { AGENT_NAMES, countsTokens } from "$lib/domain/agent";
  import { roleLabel } from "$lib/domain/chief";
  import { tr } from "$lib/i18n/i18n.svelte";
  import { retryTitle, tokenCount, tokenDetail, workerMark, workerNeed, workerPlace } from "$lib/state/chiefLabels";
  import { isUnseen, type Repos } from "$lib/state/repos.svelte";
  import PlanActions from "$lib/components/document/PlanActions.svelte";

  interface Props {
    repos: Repos;
    /** 依頼の名前 */
    key: string;
    /** 画面に出ている */
    active: boolean;
  }
  let { repos, key, active }: Props = $props();

  const chief = $derived(repos.chiefs.current);
  const request = $derived(chief && repos.chiefs.request(chief, key));

  const workerTokens = $derived(repos.chiefs.tokens(request?.workers.flatMap((w) => w.conversations) ?? []));
  const chiefTokens = $derived(chief && repos.chiefs.tokens(chief.conversations));
  /** チーフか担当に、トークン数を読めない CLI がある */
  const uncounted = $derived(
    chief !== null &&
      [chief, ...(request?.workers ?? [])].some((w) =>
        [w.cli ?? chief.cli, ...w.conversations.map((c) => c.cli)].some((c) => !countsTokens(c)),
      ),
  );

  $effect(() => {
    if (active) untrack(() => void repos.refreshUsage());
  });

  // 出している間に届いたものも、見たことにする
  $effect(() => {
    if (active && request && (!request.seen || request.workers.some(isUnseen))) repos.markRequestSeen(key);
  });
</script>

<div class="request-view">
  {#if chief && request}
    <article>
      <h2>{request.title}</h2>
      {#if request.goal}<p class="report goal">{request.goal}</p>{/if}
      {#if workerTokens || chiefTokens || uncounted}
        <p class="muted">
          {tr("使ったトークン:")}
          {#if workerTokens}
            <span title={tokenDetail(workerTokens)}>{tr("担当の合計 {0}", tokenCount(workerTokens))}</span>
          {/if}
          {#if chiefTokens}
            <span title={tokenDetail(chiefTokens)}>
              {tr("チーフ {0}（ほかの依頼の分も含む）", tokenCount(chiefTokens))}
            </span>
          {/if}
          {#if uncounted}<span>{tr("OpenCode と Antigravity CLI の分は読み取れません")}</span>{/if}
        </p>
      {/if}

      {#if request.question !== null}
        <section class="ask">
          <h3>{tr("判断待ち")}</h3>
          <p class="report">{request.question}</p>
          <button onclick={() => repos.answerQuestion(key)}>{tr("チーフに答える")}</button>
        </section>
      {/if}

      {#if request.plan}
        <section class="ask">
          <h3>{tr("作業案の確認")}</h3>
          {#if request.plan.goal && request.plan.goal !== request.goal}
            <p class="report">{request.plan.goal}</p>
          {/if}
          {#each request.plan.workers as w (w.name)}
            <div class="planned">
              <div class="head">
                <b>{w.name}</b>
                <span class="muted">{roleLabel(w.role)}</span>
                <span class="muted">{AGENT_NAMES[w.cli ?? chief.cli]}</span>
                <span class="path" title={w.worktree}>{workerPlace(repos, w)}</span>
              </div>
              <p class="report">{w.task}</p>
            </div>
          {/each}
          <PlanActions {repos} {request} />
        </section>
      {/if}

      {#if request.summary !== null}
        <section>
          <h3>{tr("まとめ")}</h3>
          <p class="report">{request.summary}</p>
        </section>
      {/if}

      {#each request.workers as w (w.seq)}
        {@const mark = workerMark(repos, w)}
        {@const need = workerNeed(repos, w)}
        {@const tokens = repos.chiefs.tokens(w.conversations)}
        <section>
          <div class="head">
            <h3>{w.name}</h3>
            <span class="state {mark.kind}">{mark.label}</span>
            <span class="muted">{roleLabel(w.role)}</span>
            <span class="path" title={w.worktree}>{workerPlace(repos, w)}</span>
            {#if tokens}
              <span class="muted" title={tokenDetail(tokens)}>{tr("{0} トークン", tokenCount(tokens))}</span>
            {/if}
            {#if repos.canOpenConversation(w)}
              <button
                class="go"
                title={tr("終わった会話を、担当の worktree のターミナルで開きます。何も頼みません")}
                onclick={() => void repos.openConversation(key, w.name)}
              >
                {tr("会話を開く")}
              </button>
            {:else if repos.workerTerm(w)}
              <button class="go" onclick={() => repos.showWorker(key, w.name)}>{tr("ターミナルへ")}</button>
            {/if}
          </div>
          {#if need}
            <div class="ask">
              <p>{need}</p>
              <button class="primary" onclick={() => repos.answerWorker(key, w.name)}>
                {tr("ターミナルを並べて開いて答える")}
              </button>
            </div>
          {/if}
          {#if w.problem}<p class="error">{w.problem}</p>{/if}
          {#if repos.canRetry(w)}
            <div>
              <button title={retryTitle(repos, w)} onclick={() => void repos.retryWorker(key, w.name)}>
                {tr("もう一度動かす")}
              </button>
            </div>
          {/if}
          <details>
            <summary>{tr("依頼文")}</summary>
            <p class="report">{w.task}</p>
          </details>
          {#each w.runs as run (run.id)}
            {#each run.followUps as text, i (i)}
              <h4>{tr("追加の指示")}</h4>
              <p class="report">{text}</p>
            {/each}
            {#each run.reports as report, i (i)}
              <h4>{tr("報告")}{report.late ? ` · ${tr("前の実行回から遅れて届いた報告")}` : ""}</h4>
              <p class="report">{report.text}</p>
            {/each}
          {/each}
        </section>
      {/each}
    </article>
  {:else}
    <p class="muted">{tr("この依頼は一覧から外されました。")}</p>
  {/if}
</div>

<style>
  /*
   * ターミナル・ファイル・差分と並ぶので、ライトでも同じ暗い地にする。中の部品（ボタンなど）も合うように、使う色を
   * ここで置き換える（状態の色は app.css のダークと同じ）
   */
  .request-view {
    --panel: var(--term-bg);
    --panel-2: var(--ink-hover);
    --border: var(--ink-line);
    --muted: var(--ink-muted);
    --accent: #4cc9f0;
    --warn: #f5a65b;
    --danger: #ff7b8a;
    --ok: #5fd3a3;
    color-scheme: dark;
    height: 100%;
    padding: 16px 20px 32px;
    overflow-y: auto;
    background: var(--panel);
    color: var(--ink-text);
    line-height: 1.7;
  }
  /* 広い区画でも、1 行が長くなりすぎないように */
  article {
    display: flex;
    flex-direction: column;
    gap: 14px;
    max-width: 860px;
  }
  h2,
  h3,
  h4,
  p {
    margin: 0;
  }
  h2 {
    font-size: 18px;
    line-height: 1.4;
  }
  h3 {
    font-size: 14px;
  }
  h4 {
    color: var(--muted);
    font-size: 12px;
    font-weight: 600;
  }
  section {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-top: 12px;
    border-top: 1px solid var(--border);
  }
  /* 利用者の答えを待っているもの */
  .ask {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
    padding: 12px 14px;
    border-top: none;
    border-radius: 8px;
    background: color-mix(in srgb, var(--warn) 10%, transparent);
  }
  .planned {
    max-width: 100%;
  }
  .report {
    max-width: 100%;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
  .goal,
  .muted {
    color: var(--muted);
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 8px;
  }
  .go {
    margin-left: auto;
  }
  .path {
    color: var(--muted);
    font-family: var(--mono);
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .state {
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
  .state.failed,
  .error {
    color: var(--danger);
  }
</style>
