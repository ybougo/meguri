import { relPath } from "$lib/domain/paths";
import type { PlanWorker } from "$lib/domain/chief";
import { inputState } from "$lib/domain/agentStatus";
import { tr } from "$lib/i18n/i18n.svelte";
import { baseName, type ChiefWorker, type Repos, type Tokens } from "$lib/state/repos.svelte";

/** 担当の状態の印 */
export interface WorkerMark {
  kind: "working" | "waiting" | "done" | "failed";
  label: string;
}

export function workerMark(repos: Pick<Repos, "workerTerm">, worker: ChiefWorker): WorkerMark {
  if (worker.phase === "preparing") return { kind: "working", label: tr("準備中") };
  if (worker.phase === "interrupted") return { kind: "waiting", label: tr("中断") };
  if (worker.phase === "done") return { kind: "done", label: tr("完了") };
  if (worker.phase === "failed") return { kind: "failed", label: tr("失敗") };
  if (worker.phase === "question") return { kind: "waiting", label: tr("質問あり") };
  const term = repos.workerTerm(worker);
  const state = term && inputState(term.status, term.hookState);
  if (state === "blocked") return { kind: "waiting", label: tr("入力待ち") };
  if (state === "error") return { kind: "failed", label: tr("エラー") };
  // 作業を止めたのに報告がない（指示を待っている）
  if (state === "idle" || state === "done") return { kind: "waiting", label: tr("入力待ち") };
  return { kind: "working", label: tr("作業中") };
}

/** 使ったトークン数の短い表し方（12.3k・4.5M） */
export function tokenCount({ input, output }: Tokens): string {
  const n = input + output;
  if (n < 1_000) return String(n);
  return n < 999_950 ? `${(n / 1_000).toFixed(1)}k` : `${(n / 1_000_000).toFixed(1)}M`;
}

/** 使ったトークン数の内訳 */
export function tokenDetail({ input, cached, output }: Tokens): string {
  const [i, c, o] = [input, cached, output].map((n) => n.toLocaleString("en-US"));
  return tr("入力 {0}（うちキャッシュ {1}）・出力 {2}", i, c, o);
}

/** 「もう一度動かす」を押すと、どう始めるか */
export function retryTitle(repos: Pick<Repos, "resumableArgs">, worker: ChiefWorker): string {
  return repos.resumableArgs(worker) === null
    ? tr("同じ依頼文で、新しいセッションとして起動します")
    : tr("同じ依頼文で、前の会話の続きから起動します");
}

/** 担当が利用者の入力を待っているなら、何を待っているか（待っていない・答えるターミナルがないなら null） */
export function workerNeed(repos: Pick<Repos, "workerTerm">, worker: ChiefWorker): string | null {
  const term = repos.workerTerm(worker);
  if (!term || term.exited || workerMark(repos, worker).kind !== "waiting") return null;
  if (worker.phase === "question") {
    return tr("担当が質問しています。チーフにも伝えてあります。直接答えるなら、担当のターミナルで入力してください。");
  }
  if (term.status?.state !== "blocked") {
    return tr("担当は手を止めていますが、報告がまだありません。ターミナルで様子を確かめ、続きを伝えてください。");
  }
  return term.status.kind === "permission"
    ? tr("担当が操作の許可を求めています。ターミナルで内容を確かめて答えてください。")
    : tr("担当がターミナルで答えを待っています。");
}

/**
 * 担当の worktree を短く表す名前。リポジトリの中ならそこからのパス、外なら絶対パス（同じ名前の
 * フォルダがほかの場所にもありうるので、承認する場所を取り違えないように）。リポジトリが 2 つ以上あれば、
 * どれのものかを頭に付ける
 */
export function workerPlace(repos: Pick<Repos, "list">, w: PlanWorker): string {
  const inside = w.repo === null ? w.worktree : relPath(w.repo, w.worktree);
  const own = w.repo !== null && w.worktree === w.repo;
  const name = own ? baseName(w.worktree) : inside;
  const place = `${w.create ? tr("新しい worktree: {0}", name) : name}${w.branch ? ` · ${w.branch}` : ""}`;
  return repos.list.length > 1 && w.repo !== null && !own ? `${baseName(w.repo)} › ${place}` : place;
}
