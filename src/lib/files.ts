import { tr } from "./i18n.svelte";
import { invoke } from "@tauri-apps/api/core";

/** ファイルの中身と最終更新（ミリ秒） */
export interface FileText {
  text: string;
  /** UTF-8 として読めない部分があった（編集させない） */
  lossy: boolean;
  mtime: number;
  /** シンボリックリンクをたどって読んだときの、リンク先の WSL のパス（最終更新の確認と保存はこちらに対して行う） */
  real: string | null;
}

/** 保存しようとしたファイルが、開いた後にほかで書き換えられていた（Rust 側の CONFLICT と同じ文） */
export const CONFLICT = "ほかで書き換えられています";

export interface DirEntry {
  name: string;
  dir: boolean;
}

/** 変更のあるファイル（HEAD との差） */
export interface Change {
  /** リポジトリのルートからのパス */
  path: string;
  /** 名前を変えたときの元のパス */
  orig: string | null;
  /** M（変更）・A（追加）・D（削除）・R（名前の変更）・U（untracked）・C（conflict） */
  kind: "M" | "A" | "D" | "R" | "U" | "C";
  /** index に入れた（git add した）変更があるか */
  staged: boolean;
}

/** HEAD との差を取るための、ファイルのある worktree */
export interface HeadRef {
  /** git を動かすディストリビューション（null なら既定） */
  gitDistro: string | null;
  worktree: string;
  /** worktree のルートからのパス */
  path: string;
  /** HEAD のコミット。変わったら HEAD の中身を読み直す */
  commit: string;
}

/**
 * distro は UNC で読むので省略できない（既定のディストリビューションの名前を渡す）。
 * シンボリックリンクは、linkText ならリンクに書かれたパスを中身として返し（git と同じ）、そうでなければリンク先を読む
 */
export function readTextFile(distro: string, path: string, linkText = false): Promise<FileText> {
  return invoke<FileText>("read_text_file", { distro, path, linkText });
}

/** 書き込んで新しい最終更新を返す。expected と最終更新が違えば書かずに CONFLICT のエラー */
export function writeTextFile(distro: string, path: string, text: string, expected: number | null): Promise<number> {
  return invoke<number>("write_text_file", { distro, path, text, expected });
}

export function fileMtime(distro: string, path: string): Promise<number | null> {
  return invoke<number | null>("file_mtime", { distro, path });
}

export function listDir(distro: string, path: string): Promise<DirEntry[]> {
  return invoke<DirEntry[]>("list_dir", { distro, path });
}

/** worktree のファイルの一覧（ルートからのパス） */
export function listFiles(distro: string | null, path: string): Promise<string[]> {
  return invoke<string[]>("list_files", { distro, path });
}

export function gitChanges(distro: string | null, path: string): Promise<Change[]> {
  return invoke<Change[]>("git_changes", { distro, path });
}

/** HEAD のときの中身。HEAD にないときは null */
export function gitHeadText(distro: string | null, worktree: string, path: string): Promise<string | null> {
  return invoke<string | null>("git_head_text", { distro, worktree, path });
}

/** エクスプローラーで開く。select ならファイル（フォルダ）のある場所を開き、それを選んだ状態にする */
export function revealInExplorer(distro: string, path: string, select: boolean): Promise<void> {
  return invoke<void>("reveal_in_explorer", { distro, path, select });
}

/** WSL のパスをつなぐ */
export function joinPath(dir: string, rel: string): string {
  return `${dir.replace(/\/+$/, "")}/${rel.replace(/^\/+/, "")}`;
}

/** dir の下なら dir からの相対パス、そうでなければそのまま */
export function relPath(dir: string, path: string): string {
  const base = dir.replace(/\/+$/, "") + "/";
  return path.startsWith(base) ? path.slice(base.length) : path;
}

/** パスを [名前, ディレクトリ] に分ける */
export function splitPath(path: string): [string, string] {
  const i = path.lastIndexOf("/");
  return i < 0 ? [path, ""] : [path.slice(i + 1), path.slice(0, i)];
}

export function changeKindLabel(kind: Change["kind"]): string {
  switch (kind) {
    case "M":
      return tr("変更");
    case "A":
      return tr("追加");
    case "D":
      return tr("削除");
    case "R":
      return tr("名前の変更");
    case "U":
      return "untracked";
    case "C":
      return "conflict";
  }
}

/** 変更を破棄して HEAD のときに戻す（元に戻せない。確認は呼ぶ側で） */
export function gitDiscard(distro: string | null, worktree: string, change: Change): Promise<void> {
  return invoke<void>("git_discard", { distro, worktree, path: change.path, orig: change.orig, kind: change.kind });
}

/** 破棄の確認の文。破棄できない（conflict）なら null */
export function discardQuestion(change: Change): string | null {
  const name = change.orig ? `${change.orig} → ${change.path}` : change.path;
  switch (change.kind) {
    case "M":
    case "D":
      return tr(
        "「{0}」の変更を破棄して HEAD の内容に戻しますか？\ngit add したものも含めて消え、元に戻せません。",
        name,
      );
    case "R":
      return tr("「{0}」の名前の変更を破棄して元に戻しますか？\n新しい名前のファイルは消え、元に戻せません。", name);
    case "A":
      return tr("追加した「{0}」を破棄しますか？\nファイルが消え（git rm -f）、元に戻せません。", name);
    case "U":
      return tr("untracked の「{0}」を削除しますか？\n元に戻せません。", name);
    case "C":
      return null;
  }
}
