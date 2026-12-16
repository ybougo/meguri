import { call } from "./invoke";
import type { Change } from "./bindings/Change";
import type { DirEntry } from "./bindings/DirEntry";
import type { FileText } from "./bindings/FileText";

export type { Change } from "./bindings/Change";
export type { ChangeKind } from "./bindings/ChangeKind";
export type { DirEntry } from "./bindings/DirEntry";
export type { FileText } from "./bindings/FileText";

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

export function fileMtime(distro: string, path: string): Promise<number | null> {
  return call("file_mtime", { distro, path });
}

export function listDir(distro: string, path: string): Promise<DirEntry[]> {
  return call("list_dir", { distro, path });
}

/** worktree のファイルの一覧（ルートからのパス） */
export function listFiles(distro: string | null, path: string): Promise<string[]> {
  return call("list_files", { distro, path });
}

export function gitChanges(distro: string | null, path: string): Promise<Change[]> {
  return call("git_changes", { distro, path });
}

/** HEAD のときの中身。HEAD にないときは null */
export function gitHeadText(distro: string | null, worktree: string, path: string): Promise<string | null> {
  return call("git_head_text", { distro, worktree, path });
}

/** エクスプローラーで開く。select ならファイル（フォルダ）のある場所を開き、それを選んだ状態にする */
export function revealInExplorer(distro: string, path: string, select: boolean): Promise<void> {
  return call("reveal_in_explorer", { distro, path, select });
}

/**
 * 変更を破棄して HEAD のときに戻す（元に戻せない。確認は呼ぶ側で）。change は確認したときの変更で、
 * 確認した後に変わっていれば（エージェントが git add・コミットしたなど）破棄せずに stale の AppError
 */
export function gitDiscard(distro: string | null, worktree: string, change: Change): Promise<void> {
  return call("git_discard", { distro, worktree, change });
}
