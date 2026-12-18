/**
 * 全文検索の置換を組み立てる（確かめる・置き換える・結果を知らせる）。ファイルの読み書きは replaceBackend を使う
 */

import { tr } from "$lib/i18n/i18n.svelte";
import type { SearchFile } from "$lib/ipc/files";
import { replaceBackend } from "$lib/app/backends";
import { askConfirm } from "$lib/state/confirm.svelte";
import type { Repos } from "$lib/state/repos.svelte";
import { replaceResults } from "$lib/state/searchReplace";

/** 置き換える場所（全文検索で探した場所）と、その中のファイル・行 */
interface ReplaceGroup {
  target: { repoId: number; root: string };
  files: SearchFile[];
}

/**
 * 全文検索の結果を置き換える。置き換える数を出して確かめてから置き換え、置き換えた数と飛ばしたファイルを知らせる。
 * 元に戻す機能はない（git の変更の破棄で戻せる）
 */
export async function replaceSearch(
  repos: Pick<Repos, "distroName" | "panes" | "notify">,
  groups: ReplaceGroup[],
  pattern: RegExp,
  replacement: string,
  regex: boolean,
) {
  const files = groups.reduce((n, g) => n + g.files.length, 0);
  const hits = groups.reduce((n, g) => n + g.files.reduce((m, f) => m + f.hits.length, 0), 0);
  if (files === 0) return;
  const message = tr(
    "{0} ファイルの {1} 行の一致を「{2}」に置き換えます。\n元に戻す機能はありません（git の変更の破棄で戻せます）。保存していない変更のあるファイルと、検索した後に書き換えられたファイルは飛ばします。",
    files,
    hits,
    replacement,
  );
  if (!(await askConfirm(message, { ok: tr("置き換える"), danger: true }))) return;
  const unsaved = (distro: string, path: string) =>
    repos.panes.some((p) =>
      p.docs.some((d) => d.kind === "file" && d.dirty && d.path === path && repos.distroName(d.repoId) === distro),
    );
  const targets = groups.map((g) => ({
    distro: repos.distroName(g.target.repoId),
    root: g.target.root,
    files: g.files,
  }));
  const result = await replaceResults(replaceBackend, targets, pattern, replacement, regex, unsaved);
  const done = tr("{0} ファイルの {1} 件を置き換えました", result.files, result.replaced);
  if (result.skipped.length === 0) {
    repos.notify(done);
    return;
  }
  const detail = result.skipped.map((s) => `${s.path}: ${s.reason}`).join("\n");
  repos.notify(tr("{0}（{1} ファイルは飛ばしました）", done, result.skipped.length), true, detail);
}
