import {
  paneIds,
  type LayoutNode,
  type SavedDoc,
  type SavedLayout,
  type SavedNode,
  type SavedPane,
} from "$lib/domain/layout";
import type { RepoEntry } from "$lib/ipc/settings";
import type { DocTab, Pane } from "./types";
import { diffDoc, fileDoc } from "./documents";
import { WorkspaceRepoActions } from "./repoActions";

/** 保存する形（設定の repos・active・layout）と、そこからの開き直し */
export abstract class WorkspacePersistence extends WorkspaceRepoActions {
  /** 保存用の形 */
  entries(): { repos: RepoEntry[]; active: number | null; layout: SavedLayout | null } {
    const repos = this.list.map((r) => ({ distro: r.distro, path: r.path, selected: r.selected }));
    const repoIndex = (id: number) => this.list.findIndex((r) => r.id === id);
    const i = this.list.findIndex((r) => r.id === this.activeId);
    const save = (node: LayoutNode): SavedNode | null => {
      if (node.kind === "pane") {
        const p = this.pane(node.id);
        const repo = p ? this.list.findIndex((r) => r.id === p.repoId) : -1;
        if (!p || repo < 0) return null;
        // 区画と別のリポジトリのファイル・差分は、そのリポジトリも保存する（閉じたリポジトリのものは保存しない）
        const saved = p.docs.filter((d) => d.repoId === p.repoId || repoIndex(d.repoId) >= 0);
        const docs: SavedDoc[] = saved.map((d) => {
          const repo = d.repoId === p.repoId ? {} : { repo: repoIndex(d.repoId) };
          return d.kind === "file"
            ? { kind: "file", path: d.path, ...repo }
            : {
                kind: "diff",
                ...repo,
                worktree: d.worktree,
                path: d.path,
                orig: d.orig,
                status: d.status,
                base: d.base,
              };
        });
        const active = saved.findIndex((d) => d.id === p.activeDocId);
        return {
          pane: {
            repo,
            path: p.path,
            terms: this.termsIn(p).filter((t) => !t.exited).length,
            docs,
            activeDoc: active >= 0 ? active : null,
          },
        };
      }
      const children = node.children.map(save);
      if (children.some((c) => c === null)) return null;
      return { dir: node.dir, sizes: [...node.sizes], children: children as SavedNode[] };
    };
    const root = this.layout && save(this.layout);
    const focused = Math.max(0, paneIds(this.layout).indexOf(this.focusedPaneId ?? -1));
    return { repos, active: i >= 0 ? i : null, layout: root ? { root, focused } : null };
  }

  /** 保存したリポジトリと区画の並びを開き直す。ターミナルは区画に出す worktree の分だけ開く */
  async restore(entries: RepoEntry[], active: number | null, saved: SavedLayout | null) {
    // ホームを `~` のまま保存していたら（初めての起動で開いたもの）、ホームの絶対パスにする。区画もパスで結び付くので、
    // ターミナルを開く前に合わせる
    const homeOf = (distro: string | null, path: string) =>
      path === "~" && this.defaultHome && this.sameDistro(distro, null) ? this.defaultHome : path;
    for (const e of entries) {
      this.list.push(this.newRepo(e.distro, homeOf(e.distro, e.path), homeOf(e.distro, e.selected ?? e.path)));
    }
    await Promise.all(this.list.map((r) => this.refresh(r.id)));

    const shows: { pane: Pane; saved: SavedPane }[] = [];
    // 保存したときの区画の順（左上から）→ 開き直した区画。開けなかった区画は null（フォーカスを、除いた分ずらさない）
    const bySavedIndex: (number | null)[] = [];
    // 設定ファイルの中身なので、型のとおりとは限らない。形の違う要素は開かずに除く
    const load = (node: SavedNode | null | undefined): LayoutNode | null => {
      if (typeof node !== "object" || node === null) return null;
      if ("pane" in node) {
        const saved = node.pane as SavedPane | null | undefined;
        const repo = typeof saved?.repo === "number" ? this.list[saved.repo] : undefined;
        if (!saved || !repo || typeof saved.path !== "string") {
          bySavedIndex.push(null);
          return null;
        }
        const path = homeOf(repo.distro, saved.path);
        const pane = this.newPane(repo.id, path);
        shows.push({ pane, saved: { ...saved, path } });
        bySavedIndex.push(pane.id);
        return { kind: "pane", id: pane.id };
      }
      if (!Array.isArray(node.children)) return null;
      const ok =
        Array.isArray(node.sizes) &&
        node.sizes.length === node.children.length &&
        node.sizes.every((s) => typeof s === "number" && s > 0);
      // 開き直せなかった子（閉じたリポジトリの区画など）を除くときは、大きさも同じ子の分を除いてから割合にする
      const kept: { child: LayoutNode; size: number }[] = [];
      node.children.forEach((c, i) => {
        const child = load(c);
        if (child) kept.push({ child, size: ok ? node.sizes[i] : 1 });
      });
      if (kept.length === 0) return null;
      if (kept.length === 1) return kept[0].child;
      const total = kept.reduce((a, k) => a + k.size, 0);
      return {
        kind: "split",
        dir: node.dir === "column" ? "column" : "row",
        children: kept.map((k) => k.child),
        sizes: kept.map((k) => k.size / total),
      };
    };
    const root = saved?.root ? load(saved.root) : null;
    if (root) {
      this.layout = root;
      for (const { pane, saved: sp } of shows) this.restorePane(pane, sp);
      const ids = paneIds(root);
      this.focusPane(bySavedIndex[saved?.focused ?? 0] ?? ids[0]);
    } else {
      const repo = this.list[active ?? 0] ?? this.list[0];
      if (repo) this.select(repo.id);
    }
  }

  /**
   * 保存した区画の中身を戻す。ターミナルは保存したときの数だけ開き直し（なかった区画には開かない）、
   * ファイル・差分のタブを開き直す（保存していなかった変更は戻らない）
   */
  protected restorePane(pane: Pane, saved: SavedPane) {
    const docs = Array.isArray(saved.docs) ? saved.docs : [];
    const terms = typeof saved.terms === "number" ? Math.min(Math.max(0, saved.terms), 8) : 0;
    this.show(pane, pane.repoId, saved.path, "never");
    // 古い設定（ターミナルの数がない）や、空になってしまう区画には 1 つ開く
    const open = Math.max(terms, docs.length === 0 ? 1 : 0);
    for (let i = this.termsIn(pane).length; i < open; i++) this.addTerminal(pane.id);
    /** 保存したタブの添字ごとの、開き直したタブ（開けなかったものは undefined） */
    const restored: (DocTab | undefined)[] = [];
    for (const d of docs) {
      const count = pane.docs.length;
      // 区画と別のリポジトリのファイル・差分は、そのリポジトリのものとして開く（指すリポジトリがなければ開かない。
      // 区画のリポジトリで開くと、別のディストリビューションの同じパスを開き、差分の破棄もそちらに効いてしまう）
      const repo = d?.repo == null ? this.find(pane.repoId) : this.list[d.repo];
      if (!repo) {
        restored.push(undefined);
        continue;
      }
      if (d?.kind === "file" && typeof d.path === "string") {
        pane.docs.push(fileDoc(repo.id, d.path, null, false));
      } else if (d?.kind === "diff" && typeof d.path === "string" && typeof d.worktree === "string") {
        const kind = (["M", "A", "D", "R", "U", "C"] as const).find((k) => k === d.status) ?? "M";
        const orig = typeof d.orig === "string" ? d.orig : null;
        const b = d.base;
        const base =
          b && typeof b.rev === "string" && typeof b.label === "string" ? { rev: b.rev, label: b.label } : null;
        pane.docs.push(diffDoc(repo.id, d.worktree, { path: d.path, orig, kind }, false, base));
      }
      restored.push(pane.docs.length > count ? pane.docs[count] : undefined);
    }
    const active = typeof saved.activeDoc === "number" ? restored[saved.activeDoc] : undefined;
    pane.activeDocId = active?.id ?? (this.termsIn(pane).length === 0 ? (pane.docs[0]?.id ?? null) : null);
  }
}
