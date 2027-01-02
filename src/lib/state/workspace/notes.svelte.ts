import type { WorktreeNote } from "$lib/ipc/settings";

/** メモを結び付けるリポジトリ（ディストリビューション名と共通の .git） */
export interface NoteRepo {
  distro: string;
  commonDir: string;
}

function repoKey(repo: NoteRepo): string {
  return `${repo.distro}\0${repo.commonDir}`;
}

function noteKey(n: Pick<WorktreeNote, "distro" | "common_dir" | "path">): string {
  return `${n.distro}\0${n.common_dir}\0${n.path}`;
}

/** 1 行のメモに入れる長さの上限（左の一覧と区画の見出しに出すので、長い依頼文は切る） */
const MAX_LENGTH = 200;

/**
 * 依頼文などを 1 行のメモにする（空白・改行・制御文字をまとめて空白にし、長ければ切る）。文字の途中（サロゲートの組の
 * 間）では切らず、対になっていないサロゲートは置き換える（設定を JSON として保存できなくならないように）
 */
export function noteText(text: string): string {
  const line = text
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD")
    .replace(/[\s\p{Cc}\u2028\u2029]+/gu, " ")
    .trim();
  const chars = Array.from(line);
  return chars.length > MAX_LENGTH ? `${chars.slice(0, MAX_LENGTH - 1).join("")}…` : line;
}

/**
 * worktree ごとの、頼んでいることの 1 行のメモ。どのワークスペースから開いても同じリポジトリなら同じメモを出すよう、
 * ワークスペースをまたいで 1 つだけ持つ（Workspaces が持ち、各 Repos に渡す）。設定ファイルに保存する
 */
export class WorktreeNotes {
  list = $state<WorktreeNote[]>([]);

  /** 保存したいときに呼ばれる */
  onchange: () => void = () => {};

  /** 状態の問い合わせに付ける番号（ワークスペースをまたいで増やす） */
  private tickets = 0;
  /** リポジトリごとの、一覧に合わせた問い合わせのうちいちばん新しい番号（画面の描き直しには使わない） */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  private readonly synced = new Map<string, number>();
  /**
   * 一覧から消えたと疑っているメモと、疑ったときに出していた問い合わせの番号のいちばん大きいもの（それより後に始めた
   * 問い合わせの答えにもなければ消す。画面の描き直しには使わない）
   */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  private readonly doubted = new Map<string, number>();
  /**
   * pending のメモと、作成を頼んだときに出していた問い合わせの番号のいちばん大きいもの（それより後に始めた問い合わせの
   * 答えでだけ pending を外す。同じ場所で作り直すとき、前の worktree が載った古い答えで外さないように）。読み込んだ
   * ものはどの答えでも外す（画面の描き直しには使わない）
   */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  private readonly pendingSince = new Map<string, number>();
  /** リポジトリごとの、最後に受け取った worktree の一覧（画面の描き直しには使わない） */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  private readonly listed = new Map<string, string[]>();

  /**
   * 状態の問い合わせを始めるときに番号を取る。同じリポジトリを複数のワークスペースで開いていると、問い合わせの答えが
   * 頼んだ順に届かないことがあるので、{@link sync} で古い答えを捨てるのに使う
   */
  ticket(): number {
    return ++this.tickets;
  }

  /** 出した問い合わせのいちばん新しい番号 */
  get lastTicket(): number {
    return this.tickets;
  }

  private find(repo: NoteRepo, path: string): WorktreeNote | undefined {
    return this.list.find((n) => n.distro === repo.distro && n.common_dir === repo.commonDir && n.path === path);
  }

  get(repo: NoteRepo | null, path: string): string {
    return repo ? (this.find(repo, path)?.text ?? "") : "";
  }

  /**
   * メモを書く（空なら消す）。pending はまだ一覧に出ていない worktree（作成を頼んだところ）のメモで、出るまでは
   * 一覧になくても消さない
   */
  set(repo: NoteRepo, path: string, text: string, pending = false) {
    const line = noteText(text);
    const found = this.find(repo, path);
    if (!line) {
      if (found) this.list = this.list.filter((n) => n !== found);
    } else if (found) {
      found.text = line;
      // 作成を頼み直したときは、一覧に出るまで消さないものに戻す（前の worktree が消えたかの確かめも取り消す）
      found.pending ||= pending;
    } else {
      this.list.push({ distro: repo.distro, common_dir: repo.commonDir, path, text: line, pending });
    }
    const id = noteKey({ distro: repo.distro, common_dir: repo.commonDir, path });
    this.doubted.delete(id);
    if (pending) this.pendingSince.set(id, this.tickets);
    this.onchange();
  }

  /** メモが空のときだけ書く（アプリから依頼を渡してエージェントを起動したとき。利用者が書いたものを上書きしない） */
  setIfEmpty(repo: NoteRepo, path: string, text: string) {
    if (!this.find(repo, path)) this.set(repo, path, text);
  }

  /**
   * リポジトリの worktree の一覧に合わせる。一覧に出たメモは pending を外す。一覧から消えた worktree のメモは、すぐには
   * 消さずに疑いを付け、その後に始めた問い合わせの答えにもなければ消す（問い合わせを始めた順と、WSL が一覧を読んだ順が
   * 違うことがあるので、作られる前に読んだ一覧で、作った worktree のメモを消さないように）。pending のものは、まだ
   * 作られていないだけなので残す。消えたかを確かめるための問い合わせが要るなら true（呼ぶ側で取り直す）
   */
  sync(repo: NoteRepo, worktrees: string[], ticket: number): boolean {
    // 先に始めた問い合わせの答えが後から届いたら、消すことには使わない。ただし一覧に出ていれば作られたことは確かなので、
    // pending は外す（外さないと、その後に消えてもメモが残り続ける）
    const key = repoKey(repo);
    if ((this.synced.get(key) ?? 0) > ticket) {
      this.unpend(repo, worktrees, ticket);
      return false;
    }
    this.synced.set(key, ticket);
    this.listed.set(key, worktrees);
    let changed = false;
    let confirm = false;
    const kept = this.list.filter((n) => {
      if (n.distro !== repo.distro || n.common_dir !== repo.commonDir) return true;
      const id = noteKey(n);
      if (worktrees.includes(n.path)) {
        this.doubted.delete(id);
        if (n.pending && this.unpends(n, ticket)) {
          n.pending = false;
          changed = true;
        }
        return true;
      }
      if (n.pending) return true;
      const since = this.doubted.get(id);
      if (since !== undefined && ticket > since) {
        this.doubted.delete(id);
        changed = true;
        return false;
      }
      if (since === undefined) {
        this.doubted.set(id, this.tickets);
        confirm = true;
      }
      return true;
    });
    if (changed) {
      this.list = kept;
      this.onchange();
    }
    return confirm;
  }

  /** 一覧に出ていた答えで pending を外せるか（作成を頼んだ後に始めた問い合わせの答えか） */
  private unpends(n: WorktreeNote, ticket: number): boolean {
    const since = this.pendingSince.get(noteKey(n));
    if (since !== undefined && ticket <= since) return false;
    this.pendingSince.delete(noteKey(n));
    return true;
  }

  private unpend(repo: NoteRepo, worktrees: string[], ticket: number) {
    let changed = false;
    for (const n of this.list) {
      if (
        n.pending &&
        n.distro === repo.distro &&
        n.common_dir === repo.commonDir &&
        worktrees.includes(n.path) &&
        this.unpends(n, ticket)
      ) {
        n.pending = false;
        changed = true;
      }
    }
    if (changed) this.onchange();
  }

  /** worktree ごとの、いちばん新しい依頼の番号（ワークスペースをまたいで共通。画面の描き直しには使わない） */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  private readonly requests = new Map<string, number>();
  private requestSeq = 0;

  /** worktree に依頼を出した。番号を返す（その worktree のいちばん新しい依頼として覚える） */
  request(repo: NoteRepo, path: string): number {
    const seq = ++this.requestSeq;
    this.requests.set(noteKey({ distro: repo.distro, common_dir: repo.commonDir, path }), seq);
    return seq;
  }

  /** その worktree のいちばん新しい依頼か（後から頼んだものがあれば、前の依頼のメモは書かない） */
  isLatestRequest(repo: NoteRepo, path: string, seq: number): boolean {
    return this.requests.get(noteKey({ distro: repo.distro, common_dir: repo.commonDir, path })) === seq;
  }

  /** 最後に受け取った一覧に worktree があるか（メモを手で書けるか） */
  isListed(repo: NoteRepo, path: string): boolean {
    return this.listed.get(repoKey(repo))?.includes(path) ?? false;
  }

  load(notes: WorktreeNote[]) {
    this.list = notes;
  }

  entries(): WorktreeNote[] {
    return this.list.map((n) => ({ ...n }));
  }
}
