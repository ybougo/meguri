import { tr } from "$lib/i18n/i18n.svelte";
import { joinPath } from "$lib/domain/paths";
import { replaceInText } from "$lib/domain/replace";
import type { FileText, SearchFile } from "$lib/ipc/files";

/** 置換に使うファイルの読み書き（本物は src/lib/app/backends.ts でつなぎ、テストでは差し替える） */
export interface ReplaceBackend {
  read(distro: string, path: string): Promise<FileText>;
  /**
   * 置き換えた中身を書く。root（探した worktree）の外とシンボリックリンクは書かず、ファイルの中身が original（読んだ
   * もの）と違えば書かずに投げる。書き始めた後に失敗したら（中身が変わったかもしれない）、投げずに incomplete で返す
   */
  write(
    distro: string,
    root: string,
    path: string,
    original: string,
    text: string,
  ): Promise<{ incomplete: string } | null>;
}

/** 置き換えるファイル。only があれば、その行だけを置き換える（確かめるのは、ファイルの一致したすべての行） */
export type ReplaceFile = SearchFile & { only?: number };

/** 置き換える場所（1 つの worktree と、その中で置き換えるファイル・行） */
export interface ReplaceTarget {
  /** ファイルを読むディストリビューション（既定のものも名前で） */
  distro: string;
  root: string;
  files: ReplaceFile[];
}

/** 置き換えなかったファイルと理由 */
export interface ReplaceSkip {
  path: string;
  reason: string;
}

export interface ReplaceResult {
  /** 置き換えた一致の数 */
  replaced: number;
  /** 書き換えたファイルの数 */
  files: number;
  skipped: ReplaceSkip[];
  /** 書き換えの途中で失敗した（中身が変わったかもしれない）ファイル */
  incomplete: ReplaceSkip[];
}

/**
 * 全文検索の結果を置き換える。ファイルごとに、保存していない変更があれば（unsaved）、検索した後に書き換えられていれば
 * （一致した行の中身が違う・読んでから書くまでに更新された）、長い行を切っていれば、UTF-8 として読めなければ置き換えず、
 * 理由を残す（エージェントが同時に書き換えているファイルを、古い中身で上書きしないように）。保存していない変更は、
 * 読んだ後にも確かめ直す（読んでいる間に編集を始めたときも上書きしないように）。元に戻す機能はない
 */
export async function replaceResults(
  backend: ReplaceBackend,
  targets: ReplaceTarget[],
  pattern: RegExp,
  replacement: string,
  unsaved: (distro: string, path: string) => boolean | Promise<boolean>,
): Promise<ReplaceResult> {
  const result: ReplaceResult = { replaced: 0, files: 0, skipped: [], incomplete: [] };
  for (const target of targets) {
    for (const file of target.files) {
      const path = joinPath(target.root, file.path);
      const skip = (reason: string) => result.skipped.push({ path, reason });
      if (await unsaved(target.distro, path)) {
        skip(tr("保存していない変更がある"));
        continue;
      }
      try {
        const read = await backend.read(target.distro, path);
        if (read.lossy) {
          skip(tr("UTF-8 として読めない"));
          continue;
        }
        if (read.real !== null) {
          skip(tr("シンボリックリンク"));
          continue;
        }
        const outcome = replaceInText(read.text, file.hits, pattern, replacement, file.only);
        if (outcome.kind === "changed") skip(tr("検索した後に書き換えられた"));
        else if (outcome.kind === "clipped") skip(tr("長い行があり、検索したときと比べられない"));
        else if (outcome.kind === "none") skip(tr("置き換えるものがない"));
        if (outcome.kind !== "ok") continue;
        if (await unsaved(target.distro, path)) {
          skip(tr("保存していない変更がある"));
          continue;
        }
        const failed = await backend.write(target.distro, target.root, path, read.text, outcome.text);
        // 書き始めた後に失敗したものは、飛ばしたものと分けて知らせる
        if (failed) {
          result.incomplete.push({ path, reason: failed.incomplete });
          continue;
        }
        result.replaced += outcome.count;
        result.files += 1;
      } catch (e) {
        skip(String(e));
      }
    }
  }
  return result;
}

/**
 * 保存していない変更のあるファイルかを確かめる関数を作る（全文検索の置換で飛ばす）。unsavedPaths は、開いているすべての
 * ワークスペースの、保存していない変更のあるファイルのパス（シンボリックリンクをたどって開いたものはリンク先も）。
 * OS がたどれるリンクで開いたファイルも見分けるよう、たどった先のパス（realPath）でも比べる。調べている間に編集を
 * 始めたものも見分けるよう、一覧が変わっていたら調べ直す
 */
export function unsavedChecker(
  unsavedPaths: (distro: string) => string[],
  realPath: (distro: string, path: string) => Promise<string | null>,
): (distro: string, path: string) => Promise<boolean> {
  const check = async (distro: string, path: string): Promise<boolean> => {
    const dirty = unsavedPaths(distro);
    if (dirty.includes(path)) return true;
    if (dirty.length === 0) return false;
    const resolve = (p: string) => realPath(distro, p).catch(() => null);
    const target = (await resolve(path)) ?? path;
    const reals = await Promise.all(dirty.map(resolve));
    if (reals.some((r) => r === target)) return true;
    const now = unsavedPaths(distro);
    if (now.includes(path)) return true;
    return now.join("\0") === dirty.join("\0") ? false : check(distro, path);
  };
  return check;
}
