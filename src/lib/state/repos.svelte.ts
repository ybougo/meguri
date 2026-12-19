/**
 * リポジトリ・区画・ターミナル・タブの状態と操作（画面はここの Repos だけを使う）。
 *
 * 中身は workspace/ に役割ごとの層で分けてあり、下の層から順に継ぐ（上の層は下の層だけを使う）:
 * base（状態と問い合わせ）→ status（git の状態）→ panes（区画）→ terminals（ターミナル）→ documents（ファイル・差分のタブ）
 * → repoActions（開く・閉じる・git の操作）→ persistence（保存と開き直し）
 */

import { WorkspacePersistence } from "./workspace/persistence";

export type * from "./workspace/types";
export type { WorkspaceBackend } from "./workspace/backend";
export type { CleanupTarget } from "./workspace/repoActions";
export * from "./workspace/labels";
export { WorktreeNotes, noteText, type NoteRepo } from "./workspace/notes.svelte";
export { Reviews, type ReviewDraft, type ViewedMark } from "./workspace/reviews.svelte";

export class Repos extends WorkspacePersistence {}
