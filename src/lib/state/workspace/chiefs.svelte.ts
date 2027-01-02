import type { TokenUsage } from "$lib/ipc/chief";
import type { ChiefEntry } from "$lib/ipc/settings";
import type { AgentCli } from "$lib/domain/agent";
import type { ChiefBox, Plan, PlanWorker } from "$lib/domain/chief";

export type ReportState = "done" | "failed" | "question";

/** CLI の会話 1 つ */
export interface Conversation {
  cli: AgentCli;
  id: string;
}

/** 使ったトークン数（input はキャッシュから読んだ分 cached を含む） */
export type Tokens = Pick<TokenUsage, "input" | "cached" | "output">;

/** 担当の報告 1 件 */
export interface WorkerReport {
  state: ReportState;
  text: string;
  /** 次の実行回を始めた後に届いた（担当の今の状態には使わない） */
  late: boolean;
}

/** 担当に 1 回頼んだ分（追加の指示を渡すたびに増える） */
export interface WorkerRun {
  id: string;
  /** この実行回で渡した追加の指示（最初の依頼なら空） */
  followUps: string[];
  reports: WorkerReport[];
}

/** チーフが起動した担当 */
export interface ChiefWorker extends PlanWorker {
  /** チーフの中での番号（実行回の ID に使う） */
  seq: number;
  /**
   * preparing: worktree ができるのを待っている、running: 頼んだ（終わったかは報告で決める）、done・failed・question:
   * 最後の実行回の報告、interrupted: 終わる前に Meguri を閉じた
   */
  phase: "preparing" | "running" | "interrupted" | ReportState;
  /** 報告せずに終わった・起動できなかった理由。なければ空 */
  problem: string;
  runs: WorkerRun[];
  termId: number | null;
  /** 完了・失敗を利用者が見た */
  seen: boolean;
  /** まだ渡していない追加の指示 */
  queued: string[];
  /** 渡したが、担当が作業を始めたとまだ分からない追加の指示（始める前に終わったら queued に戻す） */
  handed: string[];
  /** queued の先頭のうち、handed から戻した数。残っている間は自動で渡さず、利用者が渡し直すのを待つ */
  held: number;
  /** 利用者が途中で止めたので、追加の指示を自動では渡さず、利用者が渡し直すのを待つ */
  stopped: boolean;
  /** 追加の指示を渡している最中 */
  delivering: boolean;
  /** 渡している最中の追加の指示（その間に Meguri を閉じても失わないように） */
  sending: string[];
  /** sending の先頭のうち、handed から戻してあった数 */
  sendingHeld: number;
  /** 最後のセッションの会話の ID。分からなければ null */
  session: string | null;
  /** これまでの会話（使ったトークン数を合計する） */
  conversations: Conversation[];
  /** 前の会話を開いていて、動き出したとまだ分からない */
  resuming: boolean;
}

/** 利用者の確認を待っている作業案 */
export interface PendingPlan extends Plan {
  id: number;
}

/** チーフに頼んだ依頼 1 件 */
export interface ChiefRequest {
  /** チーフが付けた名前 */
  key: string;
  title: string;
  goal: string;
  plan: PendingPlan | null;
  /** 承認した作業案にある、リポジトリと worktree の組（この中での担当の追加は、確認なしで進める） */
  approved: string[];
  workers: ChiefWorker[];
  /** 利用者の判断を待っていること。なければ null */
  question: string | null;
  /** 終わったときのまとめ。まだなら null */
  summary: string | null;
  /** まとめを利用者が見た */
  seen: boolean;
}

/** チーフへの知らせ 1 件 */
export interface ChiefNote {
  name: string;
  text: string;
  /** 担当の worktree を作る指示。書くときに、起動を待っている担当のものだけを入れる（待つ間に止めた担当の分を作らせないように） */
  creates: { seq: number; line: string }[];
}

/** ワークスペースに 1 人のチーフ */
export interface Chief {
  id: string;
  /** ターミナルを開いているリポジトリ */
  repoId: number;
  /** 動いているディストリビューション（作業を頼めるのは、同じディストリビューションのリポジトリだけ） */
  distro: string | null;
  /** チーフに伝えた、作業を頼めるリポジトリ（メインの worktree のパス） */
  known: string[];
  /** 受け渡しのフォルダとスクリプト */
  box: ChiefBox;
  cli: AgentCli;
  /** チーフに渡した指示文 */
  guide: string;
  termId: number | null;
  /** 最後のセッションの会話の ID と、動かした場所。ID が分からなければ null */
  session: string | null;
  cwd: string;
  /** これまでの会話（使ったトークン数を合計する） */
  conversations: Conversation[];
  /** 会話の ID ごとの、使ったトークン数 */
  usage: Record<string, Tokens>;
  /** 前の会話を開いていて、動き出したとまだ分からない */
  resuming: boolean;
  /** 開き直してから、利用者がまだ続けていない（届いた知らせで担当を起動しない） */
  dormant: boolean;
  /** 扱い終えたが、消したとまだ確かめていない CLI からの知らせ（開き直した後にもう一度扱わないように） */
  acked: string[];
  requests: ChiefRequest[];
  /** チーフがまだ読んでいない知らせの数 */
  unread: number;
  /** まだ書けていないチーフへの知らせ（書けるまで残し、試し直す） */
  notes: ChiefNote[];
  /** 読んで続けてほしい知らせ（作業案への答え・担当の報告）を、まだチーフに伝えていなければ、置いた時刻（ms） */
  wakeAt: number | null;
  /** そのうち最後の知らせの番号（noteSeq と同じ数え方） */
  wakeSeq: number;
  /** 知らせを受け取れないときの理由。なければ空 */
  error: string;
  workerSeq: number;
  noteSeq: number;
}

/** チーフと、頼んだ依頼 */
export class Chiefs {
  current = $state<Chief | null>(null);
  /** 前に開いていたときのチーフで、記録をまだ読んでいないもの */
  previous = $state<ChiefEntry | null>(null);

  /** 置いたもの（$state の proxy）を返す */
  set(chief: Chief): Chief {
    this.current = chief;
    return this.current;
  }

  clear() {
    this.current = null;
  }

  request(chief: Chief, key: string): ChiefRequest | undefined {
    return chief.requests.find((r) => r.key === key);
  }

  /** ターミナルで動いている担当 */
  workerOfTerm(termId: number): { chief: Chief; request: ChiefRequest; worker: ChiefWorker } | undefined {
    const chief = this.current;
    for (const request of chief?.requests ?? []) {
      const worker = request.workers.find((w) => w.termId === termId);
      if (chief && worker) return { chief, request, worker };
    }
    return undefined;
  }

  /** 会話で使ったトークン数の合計。1 つも分からなければ null */
  tokens(conversations: Conversation[]): Tokens | null {
    const found = conversations.flatMap((c) => this.current?.usage[c.id] ?? []);
    if (found.length === 0) return null;
    return found.reduce((a, b) => ({
      input: a.input + b.input,
      cached: a.cached + b.cached,
      output: a.output + b.output,
    }));
  }

  /** 実行回と、それを頼んだ担当 */
  run(chief: Chief, id: string): { request: ChiefRequest; worker: ChiefWorker; run: WorkerRun } | undefined {
    for (const request of chief.requests) {
      for (const worker of request.workers) {
        const run = worker.runs.find((r) => r.id === id);
        if (run) return { request, worker, run };
      }
    }
    return undefined;
  }
}

/** 完了・失敗・質問の報告が届いて、まだ見ていない */
export function isUnseen(worker: ChiefWorker): boolean {
  return !worker.seen && !["preparing", "running", "interrupted"].includes(worker.phase);
}

/** 利用者を待っているもの（作業案の確認・判断・見ていない完了や失敗）の数 */
export function attentionCount(chief: Chief | null): number {
  return (chief?.requests ?? []).reduce(
    (n, r) =>
      n +
      Number(r.plan !== null) +
      Number(r.question !== null) +
      Number(r.summary !== null && !r.seen) +
      r.workers.filter(isUnseen).length,
    0,
  );
}
