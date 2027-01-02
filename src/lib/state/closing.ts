/**
 * 閉じる操作のうち、確認が要るもの（保存していない変更のあるファイル・動いているターミナル）。
 * 確認してから Repos の閉じる操作を呼ぶ。画面のどこから閉じても同じ確認を出すよう、ここにまとめる
 */

import { tr } from "$lib/i18n/i18n.svelte";
import { askConfirm, askEither } from "$lib/state/confirm.svelte";
import { baseName, type DocTab, type Pane, type Repo, type Repos, type TermTab } from "$lib/state/repos.svelte";
import type { Workspace, Workspaces } from "$lib/state/workspaces.svelte";

/** 閉じる操作に使う Repos のところ */
export type Closer = Pick<
  Repos,
  | "closeDoc"
  | "closeTerminal"
  | "hideTerminal"
  | "closingStops"
  | "losesRequests"
  | "closePane"
  | "closePanes"
  | "closeRepo"
  | "dirtyDocs"
  | "docsClosedWith"
>;

function confirmClose(message: string, points: string[] = []): Promise<boolean> {
  return askConfirm(message, { ok: tr("閉じる"), danger: true, points });
}

/** ファイル・差分のタブを閉じる。保存していない変更があれば確認する */
export async function closeDoc(repos: Closer, d: DocTab) {
  if (d.dirty && !(await confirmClose(tr("「{0}」に保存していない変更があります。閉じますか？", baseName(d.path))))) {
    return;
  }
  repos.closeDoc(d.id);
}

/** ファイル・差分のタブをまとめて閉じる。保存していない変更のあるものがあれば確認する */
export async function closeDocs(repos: Closer, docs: DocTab[]) {
  const dirty = docs.filter((d) => d.dirty).length;
  if (
    dirty > 0 &&
    !(await confirmClose(tr("保存していない変更のあるファイルが {0} 個あります。閉じますか？", dirty)))
  ) {
    return;
  }
  for (const d of docs) repos.closeDoc(d.id);
}

/** ターミナルを閉じるのに使う Repos のところ */
type TerminalCloser = Pick<Closer, "closeTerminal" | "hideTerminal" | "closingStops">;

/** ターミナルを閉じる。チーフか、作業中の担当のものなら確認する */
export function closeTerminal(repos: TerminalCloser, term: TermTab): Promise<void> {
  return closeTerminals(repos, [term]);
}

/**
 * ターミナルを閉じる。チーフや作業中の担当のもの（{@link Repos.closingStops}）があれば、裏で続けるか止めるかを選ばせる。
 * なければ、動いているものが 2 個以上のときに確認する（中のエージェントも止まるため）
 */
export async function closeTerminals(repos: TerminalCloser, terms: TermTab[]) {
  const working = terms.flatMap((term) => {
    const stops = repos.closingStops(term.id);
    return stops ? [{ term, stops }] : [];
  });
  const running = terms.filter((t) => !t.exited).length;
  if (working.length > 0) {
    const others = running - working.length;
    const question = working.some(({ stops }) => stops.busy)
      ? tr("チーフに頼んだ作業が進んでいます。ターミナルをどうしますか？")
      : tr("チーフのターミナルをどうしますか？");
    const answer = await askEither(question, {
      ok: tr("裏で続ける"),
      alt: tr("止めて閉じる"),
      points: [
        ...working.map(({ stops }) =>
          stops.kind === "worker"
            ? stops.resumable
              ? tr("担当 {0} の作業がまだ終わっていません。止めても、後で会話の続きから動かせます", stops.name)
              : tr("担当 {0} の作業がまだ終わっていません。止めると、途中までの会話は引き継げません", stops.name)
            : stops.busy
              ? tr("チーフを止めると、担当の報告を受けて進める役がいなくなります")
              : stops.resumable
                ? tr("チーフを止めても、起動し直すと会話の続きから話せます")
                : tr("チーフを止めると、これまでの会話は残りません（依頼の一覧は残り、起動し直すと引き継ぎます）"),
        ),
        tr("裏で続けるとタブだけが消え、左の Chief からまた開けます"),
        ...(others > 0 ? [tr("ほかの動いているターミナル {0} 個は、どちらでも止まります", others)] : []),
      ],
    });
    if (answer === null) return;
    // 確認を出している間に終わったものは、裏に残さずに閉じる
    const kept = answer === "ok" ? working.map((w) => w.term).filter((t) => !t.exited) : [];
    for (const t of terms) {
      if (kept.includes(t)) repos.hideTerminal(t.id);
      else repos.closeTerminal(t.id);
    }
    return;
  }
  const message = tr("ターミナル {0} 個を閉じますか？中で動いているプログラムも止まります。", running);
  if (running > 1 && !(await confirmClose(message))) return;
  for (const t of terms) repos.closeTerminal(t.id);
}

/** 区画を閉じる。保存していない変更のあるファイルがあれば確認する */
export function closePane(repos: Closer, p: Pane): Promise<void> {
  return closePanes(repos, [p]);
}

/**
 * 区画をまとめて閉じる（中のターミナルは裏で動き続ける）。保存していない変更のあるファイルがあれば、まとめて 1 度確認する
 */
export async function closePanes(repos: Closer, panes: Pane[]) {
  const dirty = panes.reduce((n, p) => n + repos.dirtyDocs(p.id).length, 0);
  const message = tr("保存していない変更のあるファイルが {0} 個あります。区画を閉じますか？", dirty);
  if (dirty > 0 && !(await confirmClose(message))) return;
  repos.closePanes(panes.map((p) => p.id));
}

/**
 * リポジトリを閉じる。動いているターミナルか、一緒に閉じるタブに保存していない変更のあるものがあれば確認する
 * （閉じる区画にあるほかのリポジトリのタブも一緒に閉じるので、それも数える）
 */
export async function closeRepo(repos: Closer, r: Repo) {
  const running = r.groups.flatMap((g) => g.terms).filter((t) => !t.exited).length;
  const terms = tr("「{0}」のターミナル {1} 個を閉じますか？", baseName(r.path), running);
  const loses = repos.losesRequests(r.id);
  const question = running > 0 ? terms : tr("「{0}」を閉じますか？", baseName(r.path));
  if ((running > 0 || loses) && !(await confirmClose(question, loses ? [lostRequests()] : []))) return;
  const dirty = repos.docsClosedWith(r.id).filter((d) => d.dirty).length;
  const docs = tr("保存していない変更のあるファイルが {0} 個あります。閉じますか？", dirty);
  if (dirty > 0 && !(await confirmClose(docs))) return;
  repos.closeRepo(r.id);
}

/** ワークスペースを閉じるのに使う Workspaces のところ */
export type WorkspaceCloser = Pick<Workspaces, "remove" | "displayName">;

/**
 * ワークスペースを閉じる（一覧から消す）。動いているターミナルか、保存していない変更のあるファイルがあれば確認する。
 * 動いていなくても、名前を付けた組は消えると戻せないので確認する
 */
export async function closeWorkspace(workspaces: WorkspaceCloser, ws: Workspace) {
  const repos = ws.repos;
  const running = repos?.list.flatMap((r) => r.groups.flatMap((g) => g.terms)).filter((t) => !t.exited).length ?? 0;
  const dirty = repos?.panes.flatMap((p) => p.docs).filter((d) => d.dirty).length ?? 0;
  const name = workspaces.displayName(ws);
  const stops = repos ? stopping(repos) : [];
  const loses = repos?.hasRequests() ?? ws.saved.chief !== null;
  const points = [
    ...chiefPoints(stops, loses),
    running > 0 ? tr("動いているターミナル {0} 個も止まります", running) : "",
    dirty > 0 ? tr("保存していない変更のあるファイルが {0} 個あります", dirty) : "",
  ].filter(Boolean);
  if (!(await confirmClose(tr("ワークスペース「{0}」を閉じて、一覧から消しますか？", name), points))) return;
  workspaces.remove(ws.id);
}

/** 閉じると止まる・失う、チーフと担当 */
function stopping(repos: Pick<Repos, "list" | "closingStops">) {
  return repos.list.flatMap((r) => r.groups.flatMap((g) => g.terms)).flatMap((t) => repos.closingStops(t.id) ?? []);
}

function lostRequests(): string {
  return tr("チーフの依頼の一覧と会話は、開き直しても戻りません");
}

function stoppedWorkers(stops: ReturnType<typeof stopping>): string {
  const workers = stops.filter((s) => s.kind === "worker").length;
  return workers > 0 ? tr("作業が終わっていない担当 {0} 人が止まります", workers) : "";
}

/** loses は、チーフのターミナルを閉じていても、依頼が残っている */
function chiefPoints(stops: ReturnType<typeof stopping>, loses: boolean): string[] {
  return [stoppedWorkers(stops), stops.length > 0 || loses ? lostRequests() : ""].filter(Boolean);
}

/** アプリのウィンドウを閉じてよいか。動いているチーフや作業中の担当がいれば、止まるので確認する（依頼は開き直すと一覧に戻る） */
export async function confirmQuit(workspaces: Pick<Workspaces, "opened">): Promise<boolean> {
  const stops = workspaces.opened.flatMap((w) => stopping(w.repos));
  const points = [stoppedWorkers(stops), tr("依頼の一覧は残り、開き直すと左の Chief から続けられます")].filter(Boolean);
  return stops.length === 0 || confirmClose(tr("Meguri を閉じますか？チーフと担当も止まります。"), points);
}
