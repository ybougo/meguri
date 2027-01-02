import { tr } from "$lib/i18n/i18n.svelte";
import { nameInText } from "$lib/domain/agent";
import { relPath } from "$lib/domain/paths";
import { baseName, worktreeName, type Repo, type Repos, type TermTab } from "$lib/state/repos.svelte";

/** 出す例の数 */
const MAX_EXAMPLES = 3;

/**
 * 起動したばかりのチーフのターミナルに出す、頼み方の例（ほかのターミナルと、依頼や入力があった後は空）。開いている差分・
 * ファイルと、変更のある worktree から、今の画面のまま頼めるものを先に出す
 */
export function chiefExamples(
  repos: Pick<Repos, "chiefs" | "panes" | "worktreeOf" | "list" | "distroName">,
  home: Repo,
  term: TermTab,
): string[] {
  const chief = repos.chiefs.current;
  if (!chief || chief.termId !== term.id || chief.requests.length > 0 || term.touched || term.exited) return [];
  // チーフに頼めるリポジトリ（チーフのいるものを先に）。2 つ以上あれば、worktree にリポジトリの名前を添える
  const distro = repos.distroName(home.id);
  const targets = [home, ...repos.list.filter((r) => r.id !== home.id && repos.distroName(r.id) === distro)];
  const place = (repo: Repo, path: string) => {
    const name = worktreeName(repo, path);
    const top = baseName(repo.path);
    return nameInText(targets.length > 1 && name !== top ? `${top}/${name}` : name);
  };
  const examples = repos.panes
    .flatMap((p) => p.docs.filter((d) => d.id === p.activeDocId))
    .flatMap((d) => {
      const repo = targets.find((r) => r.id === d.repoId);
      if (!repo || d.kind === "request") return [];
      if (d.kind === "diff")
        return [tr("{0} の {1} の差分をレビューして", place(repo, d.worktree), nameInText(d.path))];
      const worktree = repos.worktreeOf(repo.id, d.path);
      // 同じ名前のファイルがほかの worktree にもあるので、どこのものかを添える
      return worktree === null
        ? [tr("{0} の処理を説明して", nameInText(d.path))]
        : [tr("{0} の {1} の処理を説明して", place(repo, worktree), nameInText(relPath(worktree, d.path)))];
    });
  for (const repo of targets) {
    const worktrees = repo.status?.kind === "repo" ? repo.status.worktrees : [];
    const changed = worktrees.filter((w) => w.dirty > 0 && !w.bare && !w.prunable);
    // 選んでいる worktree を先に出す
    changed.sort((a, b) => Number(b.path === repo.selected) - Number(a.path === repo.selected));
    examples.push(...changed.map((w) => tr("{0} の変更をレビューして", place(repo, w.path))));
  }
  examples.push(tr("次の機能を、作業を分けて進めて: "), tr("次の不具合の原因を調べてから直して: "));
  return [...new Set(examples)].slice(0, MAX_EXAMPLES);
}
