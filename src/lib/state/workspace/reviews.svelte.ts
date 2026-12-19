import type { LineRef, ReviewItem } from "$lib/domain/agent";

/** ためておいた、選んだ行への指示 */
export interface ReviewDraft extends ReviewItem {
  id: number;
  /** ためたときのディストリビューション（送るときに同じか確かめる）。分からなければ null */
  distro: string | null;
}

/** 見終わった印。mtime は印を付けたときのファイルの更新時刻（なければ null）、seq は付けた順の番号 */
export interface ViewedMark {
  mtime: number | null;
  seq: number;
}

/** worktree を見分けるキー（ワークスペースの中のリポジトリの ID と worktree のパス） */
function key(repoId: number, worktree: string): string {
  return `${repoId}\0${worktree}`;
}

/**
 * レビューの途中の状態。worktree ごとに、差分・ファイルで選んだ行への指示をためておき（まとめて 1 つの依頼として送る）、
 * 変更の一覧で見終わったファイルに印を付ける（GitHub の Viewed と同じ）。アプリを閉じたら消える（保存しない）
 */
export class Reviews {
  /** worktree ごとにためた指示（ためた順） */
  drafts = $state<Record<string, ReviewDraft[]>>({});
  /**
   * worktree ごとの、見終わった印を付けたファイル（worktree からのパス）と、印を付けたときのファイルの更新時刻
   * （ファイルがなければ null）。更新時刻が変わったら印を外す
   */
  viewed = $state<Record<string, Record<string, ViewedMark>>>({});
  /** worktree ごとの、自分で選んだ送り先（agentTargets の value。画面を出し直しても、worktree を切り替えても残す） */
  dest = $state<Record<string, string>>({});
  /** 印を付けた回数（付け直した印を、付け直す前に始めた問い合わせの答えで外さないように見分ける） */
  private markSeq = 0;
  /**
   * worktree ごとの、最後にまとめて送った指示（送った後に、送り先のシェルが開けなかった・閉じていたなどで届かなかった
   * ときに、ためた状態に戻せるように）
   */
  sent = $state<Record<string, ReviewDraft[]>>({});
  private nextId = 1;

  list(repoId: number, worktree: string): ReviewDraft[] {
    return this.drafts[key(repoId, worktree)] ?? [];
  }

  /** 指示をためる。ためた数を返す */
  add(repoId: number, worktree: string, ref: LineRef, comment: string, distro: string | null = null): number {
    const k = key(repoId, worktree);
    const list = [...(this.drafts[k] ?? []), { id: this.nextId++, ref, comment: comment.trim(), distro }];
    this.drafts[k] = list;
    return list.length;
  }

  /** ためた指示を直す。空にすると取り消す */
  update(id: number, comment: string) {
    for (const [k, list] of Object.entries(this.drafts)) {
      const i = list.findIndex((d) => d.id === id);
      if (i < 0) continue;
      if (comment.trim()) list[i] = { ...list[i], comment: comment.trim() };
      else this.drafts[k] = list.filter((d) => d.id !== id);
      return;
    }
  }

  remove(id: number) {
    this.update(id, "");
  }

  /** worktree にためた指示をすべて取り消す */
  clear(repoId: number, worktree: string) {
    delete this.drafts[key(repoId, worktree)];
  }

  /** まとめて送ったので、ためた指示を「送ったもの」に移す（{@link restoreSent} で戻せる） */
  markSent(repoId: number, worktree: string) {
    const k = key(repoId, worktree);
    const list = this.drafts[k];
    if (!list?.length) return;
    this.sent[k] = list;
    delete this.drafts[k];
  }

  /** 最後にまとめて送った指示 */
  sentList(repoId: number, worktree: string): ReviewDraft[] {
    return this.sent[key(repoId, worktree)] ?? [];
  }

  /** 最後にまとめて送った指示を、ためた状態に戻す（今ためているものの前に入れる） */
  restoreSent(repoId: number, worktree: string) {
    const k = key(repoId, worktree);
    const list = this.sent[k];
    if (!list?.length) return;
    this.drafts[k] = [...list, ...(this.drafts[k] ?? [])];
    delete this.sent[k];
  }

  /** 最後にまとめて送った指示を忘れる */
  forgetSent(repoId: number, worktree: string) {
    delete this.sent[key(repoId, worktree)];
  }

  isViewed(repoId: number, worktree: string, path: string): boolean {
    // 継いだ名前（constructor など）を印と取り違えないよう、自分の項目だけを見る
    return Object.hasOwn(this.viewed[key(repoId, worktree)] ?? {}, path);
  }

  /** 見終わった印を付ける（mtime は今のファイルの更新時刻。ファイルがなければ null） */
  markViewed(repoId: number, worktree: string, path: string, mtime: number | null) {
    const k = key(repoId, worktree);
    this.viewed[k] = { ...(this.viewed[k] ?? {}), [path]: { mtime, seq: ++this.markSeq } };
  }

  /** 自分で選んだ送り先（選んでいなければ null） */
  destOf(repoId: number, worktree: string): string | null {
    return this.dest[key(repoId, worktree)] ?? null;
  }

  chooseDest(repoId: number, worktree: string, dest: string) {
    this.dest[key(repoId, worktree)] = dest;
  }

  unmarkViewed(repoId: number, worktree: string, path: string) {
    const k = key(repoId, worktree);
    const marks = this.viewed[k];
    if (!marks || !Object.hasOwn(marks, path)) return;
    this.viewed[k] = Object.fromEntries(Object.entries(marks).filter(([p]) => p !== path));
  }

  /** 印を付けたファイルと、その印 */
  viewedFiles(repoId: number, worktree: string): [string, ViewedMark][] {
    return Object.entries(this.viewed[key(repoId, worktree)] ?? {});
  }

  /**
   * 印を付けたファイルのうち、更新時刻が印を付けたときと変わったもの（now は今の更新時刻）と、変更の一覧から消えたもの
   * （paths にないもの）の印を外す
   */
  refreshViewed(
    repoId: number,
    worktree: string,
    paths: string[],
    now: Map<string, number | null>,
    marked: [string, ViewedMark][] = this.viewedFiles(repoId, worktree),
  ) {
    const marks = this.viewed[key(repoId, worktree)] ?? {};
    for (const [path, mark] of marked) {
      // 問い合わせている間に付け直した印（同じ更新時刻でも）は、古い答えで外さない
      if (!Object.hasOwn(marks, path) || marks[path].seq !== mark.seq) continue;
      const current = now.get(path);
      if (!paths.includes(path) || (current !== undefined && current !== mark.mtime)) {
        this.unmarkViewed(repoId, worktree, path);
      }
    }
  }
}
