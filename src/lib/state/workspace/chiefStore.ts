import { tr } from "$lib/i18n/i18n.svelte";
import { chiefFiles } from "$lib/domain/chief";
import type { ChiefEntry } from "$lib/ipc/settings";
import { WorkspaceChief } from "./chief";
import { fromRecord, toRecord } from "./chiefRecord";
import type { Chief } from "./chiefs.svelte";
import { errorLine } from "./labels";

/** 続けて変わったものをまとめて書くまでの時間 */
const SAVE_DELAY_MS = 300;

/** チーフと依頼の記録を、エージェントの書けないフォルダに残し、アプリを開き直したら一覧に戻す */
export abstract class WorkspaceChiefStore extends WorkspaceChief {
  /** 開き直した後も、区画に出していないリポジトリの状態を裏で取っている間は終わらない */
  restoredStatus: Promise<unknown> = Promise.resolve();
  /** 最後に書いた（書こうとしている）記録 */
  private recorded = "";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<boolean> = Promise.resolve(true);
  private loading: Promise<boolean> | null = null;
  /** 開き直した後の、受け渡しのフォルダの用意 */
  private box: Promise<void> | null = null;
  /** 記録を書けないと知らせた（書けるまで、変わるたびには知らせない） */
  private warned = false;

  /** 設定に残す、チーフの置き場所 */
  chiefEntry(): ChiefEntry | null {
    const chief = this.chiefs.current;
    return chief ? { id: chief.id, distro: chief.distro } : this.chiefs.previous;
  }

  /** 記録が変わっていれば、少し待って書く（画面が、チーフが変わるたびに呼ぶ） */
  saveChief() {
    const chief = this.chiefs.current;
    if (!chief || toRecord(chief) === this.recorded) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flushChief(), SAVE_DELAY_MS);
  }

  /** まだ書いていない記録を書き、書き終わるのを待つ。残せたら true */
  flushChief(): Promise<boolean> {
    clearTimeout(this.timer);
    this.saving = this.saving.then(async () => {
      const chief = this.chiefs.current;
      const text = chief && toRecord(chief);
      if (!chief || !text || text === this.recorded) return true;
      try {
        await this.backend.chief.write(chief.distro, chief.id, [{ name: "record.json", text }]);
        this.recorded = text;
        this.warned = false;
        return true;
      } catch (e) {
        if (!this.warned && this.chiefs.current === chief) {
          this.notifyError(tr("チーフの依頼の記録を保存できません"), e);
          this.warned = true;
        }
        return false;
      }
    });
    return this.saving;
  }

  protected override persistChief(): Promise<boolean> {
    return this.flushChief();
  }

  /** 読めない前のチーフの記録を消し、新しく始められるようにする */
  async discardPrevious() {
    // 読んでいる途中なら待ち、読めて一覧に戻ったら消さない。消している間は読ませない
    if (this.loading) await this.loading;
    const { previous } = this.chiefs;
    if (!previous || this.loading) return;
    this.loading = this.erase(previous).finally(() => (this.loading = null));
    await this.loading;
  }

  private async erase(entry: ChiefEntry): Promise<boolean> {
    try {
      await this.backend.chief.close(entry.distro, entry.id);
    } catch (e) {
      this.notifyError(tr("前のチーフの依頼の記録を消せません"), e);
      return false;
    }
    if (this.chiefs.previous === entry) this.chiefs.previous = null;
    this.onchange();
    return true;
  }

  /** 前に開いていたときのチーフを、止まった状態で一覧に戻す（利用者が続けるまで CLI は起動しない） */
  restoreChief(entry: ChiefEntry | null) {
    if (this.chiefs.current) return;
    this.chiefs.previous = entry;
    if (entry) void this.loadPrevious();
  }

  override loadPrevious(): Promise<boolean> {
    if (!this.chiefs.previous) return Promise.resolve(true);
    this.loading ??= this.load(this.chiefs.previous).finally(() => (this.loading = null));
    return this.loading;
  }

  private async load(entry: ChiefEntry): Promise<boolean> {
    const { ends } = this;
    const { id, distro } = entry;
    let text: string;
    try {
      // リポジトリの一覧がそろってから戻す（途中の一覧を、増減したとチーフに伝えないように）
      await this.restoredStatus;
      text = await this.backend.chief.load(distro, id);
    } catch (e) {
      if (this.ends === ends) this.notifyError(tr("前のチーフの依頼を読み込めません"), e);
      return false;
    }
    if (this.ends !== ends || this.chiefs.previous !== entry) return false;
    const chief = fromRecord(text, { id, distro, repoId: -1 });
    if (!chief && text.trim()) {
      this.notify(tr("前のチーフの依頼の記録を読み取れません"), true);
      return false;
    }
    const repos = chief ? this.list.filter((r) => this.keepsChief(chief, r)) : [];
    const repo = chief && (repos.find((r) => this.mainPath(r) === chief.cwd) ?? repos.at(0));
    this.chiefs.previous = null;
    if (!chief || !repo) {
      void this.backend.chief.close(distro, id).catch(() => {});
      this.onchange();
      return true;
    }
    chief.repoId = repo.id;
    const restored = this.chiefs.set(chief);
    this.box = null;
    try {
      await this.prepareBox(restored);
    } catch (e) {
      restored.error = errorLine(e);
    }
    // 閉じる直前に届いていた知らせから受け取る
    void this.receive(restored);
    return true;
  }

  /**
   * 受け渡しのフォルダと、依頼文の読み方を置き直す（長く使わないと消える）。チーフを続ければそのときに置くので、
   * それより先に担当を動かすときのためのもの。失敗したら、次に使うときに試し直す
   */
  protected override prepareBox(chief: Chief): Promise<void> {
    this.box ??= this.placeBox(chief).catch((e: unknown) => {
      this.box = null;
      throw e;
    });
    return this.box;
  }

  private async placeBox(chief: Chief) {
    const { distro, id } = chief;
    const box = await this.backend.chief.open(distro, id, chief.known);
    await this.backend.chief.write(distro, id, chiefFiles(box, chief.guide));
    chief.box = box;
  }

  override endChief() {
    clearTimeout(this.timer);
    this.recorded = "";
    const { previous } = this.chiefs;
    this.chiefs.previous = null;
    super.endChief();
    if (previous) void this.backend.chief.close(previous.distro, previous.id).catch(() => {});
  }
}
