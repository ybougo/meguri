import { call, toAppError, type AppError } from "./invoke";
import type { BranchChanges } from "./bindings/BranchChanges";
import type { Change } from "./bindings/Change";
import type { DirEntry } from "./bindings/DirEntry";
import type { FileText } from "./bindings/FileText";
import type { SearchQuery } from "./bindings/SearchQuery";
import type { SearchResult } from "./bindings/SearchResult";

export type { BranchChanges } from "./bindings/BranchChanges";
export type { Change } from "./bindings/Change";
export type { ChangeKind } from "./bindings/ChangeKind";
export type { DirEntry } from "./bindings/DirEntry";
export type { FileText } from "./bindings/FileText";
export type { SearchFile } from "./bindings/SearchFile";
export type { SearchHit } from "./bindings/SearchHit";
export type { SearchQuery } from "./bindings/SearchQuery";
export type { SearchResult } from "./bindings/SearchResult";

/**
 * テキストのファイルを読む。ないときは not_found の AppError。
 * distro は UNC で読むので省略できない（既定のディストリビューションの名前を渡す）。
 * シンボリックリンクは、linkText ならリンクに書かれたパスを中身として返し（git と同じ）、そうでなければリンク先を読む
 */
export function readTextFile(distro: string, path: string, linkText = false): Promise<FileText> {
  return call("read_text_file", { distro, path, linkText });
}

/** 書き込んで新しい最終更新を返す。expected と最終更新が違う・消えていたときは書かずに conflict の AppError */
export function writeTextFile(distro: string, path: string, text: string, expected: number | null): Promise<number> {
  return call("write_text_file", { distro, path, text, expected });
}

/**
 * 全文検索の置換で書き換える。root（探した worktree）の外とシンボリックリンクは書かず、中身が original と違えば
 * 書かずに conflict の AppError
 */
export function replaceTextFile(distro: string, root: string, path: string, original: string, text: string) {
  return call("replace_text_file", { distro, root, path, original, text });
}

/** シンボリックリンクをたどった先の WSL のパス（たどれなければ null） */
export function realPath(distro: string, path: string): Promise<string | null> {
  return call("real_path", { distro, path });
}

export function fileMtime(distro: string, path: string): Promise<number | null> {
  return call("file_mtime", { distro, path });
}

/** ファイルが変わったかを見分ける値（最終更新・大きさ・中身から作る。ないときは null） */
export function fileStamp(distro: string, path: string): Promise<string | null> {
  return call("file_stamp", { distro, path });
}

export function listDir(distro: string, path: string): Promise<DirEntry[]> {
  return call("list_dir", { distro, path });
}

/** worktree のファイルの一覧（ルートからのパス） */
export function listFiles(distro: string | null, path: string): Promise<string[]> {
  return call("list_files", { distro, path });
}

/**
 * worktree（git でなければフォルダ）の中を全文検索する。パスは path からの相対パス。
 * 結果の数と行の長さには上限がある（超えたら truncated・clipped）。正規表現の誤りなどは AppError
 */
export function searchText(distro: string | null, path: string, query: SearchQuery): Promise<SearchResult> {
  return call("search_text", { distro, path, query });
}

export function gitChanges(distro: string | null, path: string): Promise<Change[]> {
  return call("git_changes", { distro, path });
}

/** ブランチの変更（既定のブランチとの分岐点から、今の作業ツリーまで）。比べる相手がないときは null */
export function gitBranchChanges(distro: string | null, path: string): Promise<BranchChanges | null> {
  return call("git_branch_changes", { distro, path });
}

/** rev（HEAD かコミットのハッシュ）のときの中身。そのときになかったら null */
export function gitShowText(
  distro: string | null,
  worktree: string,
  rev: string,
  path: string,
): Promise<string | null> {
  return call("git_show_text", { distro, worktree, rev, path });
}

/** HEAD のときの中身。HEAD にないときは null */
export function gitHeadText(distro: string | null, worktree: string, path: string): Promise<string | null> {
  return gitShowText(distro, worktree, "HEAD", path);
}

/** エクスプローラーで開く。select ならファイル（フォルダ）のある場所を開き、それを選んだ状態にする */
export function revealInExplorer(distro: string, path: string, select: boolean): Promise<void> {
  return call("reveal_in_explorer", { distro, path, select });
}

/** 破棄する前に、対象の状態を調べて覚える。対象の順に照合する値を返す（1 件でも調べられなければ失敗） */
export function gitPrepareDiscard(distro: string | null, worktree: string, changes: Change[]): Promise<string[]> {
  return call("git_prepare_discard", { distro, worktree, changes });
}

/**
 * 変更を破棄して HEAD のときに戻す（元に戻せない。確認は呼ぶ側で）。changes は確認したときの変更、snapshots は
 * gitPrepareDiscard の値で、確認した後に変わっていれば（エージェントが git add・コミットしたなど）その 1 件だけを
 * 破棄しない（stale）。対象の順に、破棄できなかった理由（できたら null）を返す
 */
export async function gitDiscard(
  distro: string | null,
  worktree: string,
  changes: Change[],
  snapshots: string[],
): Promise<(AppError | null)[]> {
  const errors = await call("git_discard", { distro, worktree, changes, snapshots });
  return errors.map((e) => e && toAppError(e));
}
