/**
 * 全文検索の置換を組み立てる（確かめる・置き換える・結果を知らせる）。ファイルの読み書きは replaceBackend を使う
 */

import { tr } from "$lib/i18n/i18n.svelte";
import { replaceBackend } from "$lib/app/backends";
import { askConfirm } from "$lib/state/confirm.svelte";
import type { Repos } from "$lib/state/repos.svelte";
import { replaceResults, type ReplaceFile } from "$lib/state/searchReplace";

/** 置き換える場所（全文検索で探した場所）と、その中のファイル・行 */
interface ReplaceGroup {
  target: { repoId: number; root: string };
  files: ReplaceFile[];
}

/**
 * 全文検索の結果を置き換える。置き換える数を出して確かめてから置き換え、置き換えた数と飛ばしたファイルを知らせる。
 * 元に戻す機能はない（git の変更の破棄で戻せる）
 */
export async function replaceSearch(
  repos: Pick<Repos, "distroName" | "notify">,
  /** 開いているどれかのワークスペースで、保存していない変更のあるファイルか（ほかのワークスペースで編集中のものも飛ばす） */
  unsaved: (distro: string, path: string) => Promise<boolean>,
  groups: ReplaceGroup[],
  pattern: RegExp,
  replacement: string,
) {
  const files = groups.reduce((n, g) => n + g.files.length, 0);
  // 1 行だけ置き換えるときは、その行だけを数える
  const hits = groups.reduce(
    (n, g) => n + g.files.reduce((m, f) => m + (f.only !== undefined ? 1 : f.hits.length), 0),
    0,
  );
  if (files === 0) return;
  const message = tr(
    "{0} ファイルの {1} 行の一致を「{2}」に置き換えます。\n元に戻す機能はありません（git の変更の破棄で戻せます）。保存していない変更のあるファイルと、検索した後に書き換えられたファイルは飛ばします。",
    files,
    hits,
    replacement,
  );
  if (!(await askConfirm(message, { ok: tr("置き換える"), danger: true }))) return;
  const targets = groups.map((g) => ({
    distro: repos.distroName(g.target.repoId),
    root: g.target.root,
    files: g.files,
  }));
  const result = await replaceResults(replaceBackend, targets, pattern, replacement, unsaved);
  const done = tr("{0} ファイルの {1} 件を置き換えました", result.files, result.replaced);
  if (result.skipped.length === 0 && result.incomplete.length === 0) {
    repos.notify(done);
    return;
  }
  const detail = [...result.incomplete, ...result.skipped].map((s) => `${s.path}: ${s.reason}`).join("\n");
  // 書き込みの途中で失敗したものは、狭くても見えるよう先頭に出す
  const incomplete =
    result.incomplete.length > 0
      ? tr("{0} ファイルは書き込みの途中で失敗し、中身が変わっているかもしれません", result.incomplete.length)
      : "";
  const skipped = result.skipped.length > 0 ? tr("{0} ファイルは飛ばしました", result.skipped.length) : "";
  repos.notify([incomplete, done, skipped].filter(Boolean).join("・"), true, detail);
}
