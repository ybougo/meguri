import type { Chief, ChiefRequest, ChiefWorker } from "./chiefs.svelte";
import { newId } from "./ids";

/** 記録の形の版 */
const VERSION = 1;

/** 開き直したら決め直すもの（ターミナル・画面の中の番号・問い合わせると分かるもの） */
type Live = "id" | "distro" | "repoId" | "termId" | "error" | "unread" | "resuming" | "dormant" | "wakeAt";

/** アプリを開き直しても続けられるように残す、チーフと依頼の記録 */
export function toRecord(chief: Chief): string {
  const { cwd, session, conversations, usage, known, box, cli, guide } = chief;
  const { acked, notes, workerSeq, noteSeq, wakeSeq, requests } = chief;
  const kept: Omit<Chief, Live> = {
    ...{ cwd, session, conversations, usage, known, box, cli, guide },
    ...{ acked, notes, workerSeq, noteSeq, wakeSeq, requests },
  };
  return JSON.stringify({ v: VERSION, wake: chief.wakeAt !== null, ...kept });
}

/** ターミナルはアプリと一緒に止まったので、終わっていない担当は中断にし、渡し終えていない指示は利用者が渡し直すのを待つ */
function restoreWorker(worker: ChiefWorker): ChiefWorker {
  const waits = worker.phase === "preparing" && worker.create;
  const cut = !waits && ["preparing", "running", "question"].includes(worker.phase);
  const { queued, handed, sending, held } = worker;
  // 渡ったかもしれないもの（held）を先頭にまとめる。渡している途中のものはまだ渡していないので、遅れて届いた報告で消さない
  const back = [...handed, ...queued.slice(0, held), ...sending];
  return {
    ...worker,
    phase: cut ? "interrupted" : worker.phase,
    seen: cut || worker.seen,
    queued: [...back, ...queued.slice(held)],
    handed: [],
    sending: [],
    sendingHeld: 0,
    held: handed.length + held + worker.sendingHeld,
    stopped: worker.stopped || cut || back.length + queued.length > 0,
    termId: null,
    delivering: false,
    resuming: false,
  };
}

function restoreRequest(request: ChiefRequest): ChiefRequest {
  return {
    ...request,
    plan: request.plan && { ...request.plan, id: newId() },
    workers: request.workers.map(restoreWorker),
  };
}

/** 記録を読む。形が違えば null */
export function fromRecord(text: string, place: Pick<Chief, "id" | "distro" | "repoId">): Chief | null {
  try {
    const { v, wake, ...kept } = JSON.parse(text) as { v: number; wake: boolean } & Omit<Chief, Live | "wakeSeq"> &
      Partial<Pick<Chief, "wakeSeq">>;
    if (v !== VERSION) return null;
    return {
      ...kept,
      ...place,
      // 番号のない記録なら、最後の知らせを読んでほしいものとする
      wakeSeq: kept.wakeSeq ?? kept.noteSeq,
      requests: kept.requests.map(restoreRequest),
      termId: null,
      error: "",
      unread: 0,
      resuming: false,
      dormant: true,
      wakeAt: wake ? Date.now() : null,
    };
  } catch {
    return null;
  }
}
