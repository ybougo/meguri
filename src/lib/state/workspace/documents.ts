import type { Change } from "$lib/ipc/files";
import type { DiffBase, HeadRef } from "$lib/domain/changes";
import type { FindQuery } from "$lib/domain/find";
import { insertPane } from "$lib/domain/layout";
import type { DocTab, Pane } from "./types";
import { WorkspaceTerminals } from "./terminals";
import { newId } from "./ids";

export function fileDoc(
  repoId: number,
  path: string,
  line: number | null,
  preview: boolean,
  find: FindQuery | null = null,
): DocTab {
  return { id: newId(), kind: "file", repoId, path, line, reveal: 0, find, dirty: false, preview };
}

export function diffDoc(
  repoId: number,
  worktree: string,
  change: Pick<Change, "path" | "orig" | "kind">,
  preview: boolean,
  base: DiffBase | null = null,
): DocTab {
  const { path, orig, kind: status } = change;
  return { id: newId(), kind: "diff", repoId, worktree, path, orig, status, base, dirty: false, preview };
}

/** 区画のファイル・差分のタブ */
export abstract class WorkspaceDocuments extends WorkspaceTerminals {
  /**
   * フォーカスしている区画でファイルを開く（開いていればそのタブに移り、行に移る）。
   * preview なら仮のタブで開き、区画の仮のタブ（保存していない変更のないもの）と入れ替える（VS Code と同じ）。
   * repoId はファイルのあるリポジトリ（省けば開く区画のリポジトリ）。開く区画はフォーカスしている区画で決まり、ファイルの
   * リポジトリと違うことがある（全文検索でほかのリポジトリのファイル、ほかのリポジトリの差分から「開く」）ので、分かっているときは渡す
   */
  openFile(path: string, line: number | null = null, preview = false, repoId?: number, find: FindQuery | null = null) {
    // 閉じたリポジトリのファイルは開かない（区画のリポジトリや既定のディストリビューションの、同じパスを開いてしまう）
    if (repoId !== undefined && !this.find(repoId)) return;
    const pane = this.docTarget();
    if (!pane) return;
    // 同じパスでも、ディストリビューションが違えば別のファイル
    const distro = this.distroName(repoId ?? pane.repoId);
    const doc = pane.docs.find((d) => d.kind === "file" && d.path === path && this.distroName(d.repoId) === distro);
    if (doc?.kind === "file") {
      doc.line = line;
      doc.find = find;
      doc.reveal++;
      if (!preview) doc.preview = false;
      this.showDoc(pane, doc);
    } else {
      this.addDoc(pane, fileDoc(repoId ?? pane.repoId, path, line, preview, find));
    }
  }

  /**
   * フォーカスしている区画で、worktree の変更の差分を開く。preview は openFile と同じ。
   * base は比べる相手（null なら HEAD）。同じファイルの差分のタブがあれば、比べる相手もそれに替える
   */
  openDiff(worktree: string, change: Change, preview = false, base: DiffBase | null = null) {
    const pane = this.docTarget();
    if (!pane) return;
    const distro = this.distroName(pane.repoId);
    const doc = pane.docs.find(
      (d) =>
        d.kind === "diff" && d.worktree === worktree && d.path === change.path && this.distroName(d.repoId) === distro,
    );
    if (doc?.kind === "diff") {
      doc.status = change.kind;
      doc.orig = change.orig;
      doc.base = base;
      if (!preview) doc.preview = false;
      this.showDoc(pane, doc);
    } else {
      this.addDoc(pane, diffDoc(pane.repoId, worktree, change, preview, base));
    }
  }

  /**
   * ファイル・差分を開く区画を選ぶ（上をエディタ、下をターミナルとして使えるように）。
   *
   * 1. フォーカスしている区画にファイル・差分のタブがあれば（エディタの区画）、そこ
   * 2. ターミナルだけの区画なら、同じ worktree を出しているエディタの区画
   * 3. なければ、その区画の上にエディタの区画を作る（ターミナルは開かない）
   */
  protected docTarget(): Pane | null {
    const focused = this.focusedPane;
    if (!focused) return null;
    if (focused.docs.length > 0 || this.termsIn(focused).length === 0 || !this.layout) return focused;
    const editor = this.panes.find(
      (p) => p !== focused && p.docs.length > 0 && p.repoId === focused.repoId && p.path === focused.path,
    );
    if (editor) return editor;
    const created = this.newPane(focused.repoId, focused.path);
    this.layout = insertPane(this.layout, focused.id, "top", created.id);
    return created;
  }

  /** 仮のタブなら、区画の仮のタブ（保存していない変更のないもの）と同じ場所で入れ替える */
  protected addDoc(pane: Pane, doc: DocTab) {
    const i = doc.preview ? pane.docs.findIndex((d) => d.preview && !d.dirty) : -1;
    if (i >= 0) pane.docs[i] = doc;
    else pane.docs.push(doc);
    this.showDoc(pane, doc);
  }

  /**
   * ファイルのタブを、同じ場所で差分のタブに入れ替える（開こうとしたファイルを消していた・名前を変えていたとき）。
   * 区画に同じ差分のタブがあれば、ファイルのタブを閉じてそちらに移る
   */
  replaceWithDiff(docId: number, worktree: string, change: Change) {
    const found = this.findDoc(docId);
    if (!found || found.doc.kind !== "file") return;
    const { pane, doc } = found;
    const distro = this.distroName(doc.repoId);
    const same = pane.docs.find(
      (d) =>
        d.kind === "diff" && d.worktree === worktree && d.path === change.path && this.distroName(d.repoId) === distro,
    );
    if (same) {
      this.closeDoc(docId);
      this.showDoc(pane, same);
      return;
    }
    const diff = diffDoc(doc.repoId, worktree, change, doc.preview);
    pane.docs[pane.docs.indexOf(doc)] = diff;
    if (pane.activeDocId === docId) pane.activeDocId = diff.id;
    this.onchange();
  }

  protected showDoc(pane: Pane, doc: DocTab) {
    pane.activeDocId = doc.id;
    this.focusPane(pane.id);
    this.onchange();
  }

  /**
   * 開こうとしたファイルがなかったとき、消したファイルなら HEAD の内容の差分に、名前を変える前のパスなら
   * 名前の変更の差分に切り替える（ターミナルの git status のパスを押したときなど）
   */
  async openMissing(docId: number, head: HeadRef | null) {
    if (!head) return;
    const changes = await this.backend.gitChanges(head.gitDistro, head.worktree).catch(() => []);
    const change =
      changes.find((c) => c.path === head.path && c.kind === "D") ?? changes.find((c) => c.orig === head.path);
    if (change) this.replaceWithDiff(docId, head.worktree, change);
  }

  /** 仮のタブを確定する（タブのダブルクリック・一覧のダブルクリック・編集したとき） */
  pinDoc(docId: number) {
    const found = this.findDoc(docId);
    if (found) found.doc.preview = false;
  }

  selectDoc(docId: number) {
    const found = this.findDoc(docId);
    if (!found) return;
    this.showDoc(found.pane, found.doc);
  }

  /** 編集したら仮のタブは確定する */
  /** ファイルのタブが、シンボリックリンクをたどって開いたリンク先（全文検索の置換で、編集中のファイルを見分ける） */
  setDocReal(docId: number, real: string | null) {
    const found = this.findDoc(docId);
    if (found?.doc.kind === "file") found.doc.real = real;
  }

  setDocDirty(docId: number, dirty: boolean) {
    const found = this.findDoc(docId);
    if (found?.doc.kind !== "file") return;
    found.doc.dirty = dirty;
    if (dirty) found.doc.preview = false;
  }

  /** ファイル・差分のタブを閉じる（保存していない変更の確認は呼ぶ側で）。区画が空になれば閉じる */
  closeDoc(docId: number) {
    const found = this.findDoc(docId);
    if (!found) return;
    const { pane, doc } = found;
    const i = pane.docs.indexOf(doc);
    pane.docs.splice(i, 1);
    if (pane.activeDocId === docId) {
      pane.activeDocId = pane.docs[Math.min(i, pane.docs.length - 1)]?.id ?? null;
    }
    this.settleEmptied(pane);
    this.onchange();
  }

  /** フォーカスしている区画のタブ（ターミナル、ファイル・差分の順）を delta だけ移動する（端で折り返す） */
  cycleTerminal(delta: number) {
    const pane = this.focusedPane;
    if (!pane) return;
    const tabs = [
      ...this.termsIn(pane).map((t) => ({ term: true, id: t.id })),
      ...pane.docs.map((d) => ({ term: false, id: d.id })),
    ];
    if (tabs.length === 0) return;
    const i = tabs.findIndex((t) =>
      pane.activeDocId == null ? t.term && t.id === pane.activeTermId : t.id === pane.activeDocId,
    );
    const next = tabs[(i + delta + tabs.length) % tabs.length];
    if (next.term) this.selectTerminal(next.id);
    else this.selectDoc(next.id);
  }
}
