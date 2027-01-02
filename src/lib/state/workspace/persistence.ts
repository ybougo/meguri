import {
  appendNodeRight,
  paneIds,
  type LayoutNode,
  type SavedDoc,
  type SavedLayout,
  type SavedNode,
  type SavedPane,
} from "$lib/domain/layout";
import type { RepoEntry } from "$lib/ipc/settings";
import { canResume, RESUMABLE_CLIS, type AgentCli } from "$lib/domain/agent";
import type { DocTab, Pane, Repo, TermTab } from "./types";
import { diffDoc, fileDoc } from "./documents";
import { WorkspaceChiefStore } from "./chiefStore";

/** 保存する形（設定の repos・active・layout）と、そこからの開き直し */

/**
 * 区画ごとに開き直すターミナルの数の上限（壊れた設定で、たくさんのシェルを開かないように）。前回の会話を続けて足した
 * ターミナルの分も残るよう、余裕を持たせる
 */
const MAX_RESTORED_TERMS = 16;

/**
 * 前回の会話を続けられる CLI として保存するもの。前回の会話を続けて開き、まだ動き出したと分からないターミナルは
 * 含めない（元の案内のほうを残すので、同じ会話を 2 つと数えないように）。元のターミナルと置き換えたものは含める
 */
export function savedCli(t: TermTab): AgentCli | null {
  if (t.resumeFrom !== null && t.resumeFrom !== t.id) return null;
  const cli = t.cli ?? t.resume?.cli ?? null;
  return canResume(cli) ? cli : null;
}

/** 開き直すために保存するか。終わったターミナルでも、前回の会話を続けられずに終わったものは案内が残っているので保存する */
function isSaved(t: TermTab): boolean {
  return !t.exited || t.resume !== null;
}

/**
 * 保存するターミナル。開き直す上限を超えるときは、続きから開ける会話のもの（{@link savedCli}）を先に残す（並びは保つ）
 */
function keptTerms(terms: TermTab[]): TermTab[] {
  if (terms.length <= MAX_RESTORED_TERMS) return terms;
  const isAgent = (t: TermTab) => savedCli(t) !== null;
  const keep = new Set([...terms.filter(isAgent), ...terms.filter((t) => !isAgent(t))].slice(0, MAX_RESTORED_TERMS));
  return terms.filter((t) => keep.has(t));
}

/** 保存した区画が指すリポジトリの添字（設定ファイルの中身なので、形の違う要素は除く） */
function savedRepoIndexes(node: SavedNode | null | undefined): unknown[] {
  if (typeof node !== "object" || node === null) return [];
  if ("pane" in node) return [(node.pane as SavedPane | null | undefined)?.repo];
  return Array.isArray(node.children) ? node.children.flatMap(savedRepoIndexes) : [];
}

export abstract class WorkspacePersistence extends WorkspaceChiefStore {
  /**
   * 同じディストリビューションの worktree で動かしている CLI の数（すべてのワークスペースの分。Workspaces が入れる）。
   * 入っていなければ、このワークスペースの分だけ数える
   */
  agentCounter: ((distro: string, path: string, cli: AgentCli) => number) | null = null;

  /** このワークスペースで、同じディストリビューションの worktree で動かしている CLI の数 */
  localAgentCount(distro: string, path: string, cli: AgentCli): number {
    return this.list.reduce((n, r) => {
      const terms = this.group(r, path)?.terms ?? [];
      return (
        n +
        terms.filter(
          (t) =>
            isSaved(t) && savedCli(t) === cli && (t.distro ?? t.resume?.distro ?? this.distroName(r.id)) === distro,
        ).length
      );
    }, 0);
  }

  private agentCount(distro: string, path: string, cli: AgentCli): number {
    return this.agentCounter ? this.agentCounter(distro, path, cli) : this.localAgentCount(distro, path, cli);
  }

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
        // 依頼は、開き直した後に記録を読むまで出せないので保存しない
        const saved = p.docs
          .filter((d) => d.kind !== "request")
          .filter((d) => d.repoId === p.repoId || repoIndex(d.repoId) >= 0);
        // 依頼だけの区画は、開き直しても何も出せない
        if (p.docs.length > 0 && saved.length === 0 && this.termsIn(p).length === 0) return null;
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
        const all = this.termsIn(p).filter(isSaved);
        const live = keptTerms(all);
        const cliOf = savedCli;
        const distroOf = (t: TermTab) => t.distro ?? t.resume?.distro ?? this.distroName(p.repoId);
        // 会話を選ぶ画面にするかは、同じディストリビューションの同じ worktree で動かしていた同じ CLI を、すべての
        // ワークスペース・区画をまたいで数える（上限で残さなかったものも）
        const several = (t: TermTab) => {
          const cli = cliOf(t);
          return cli !== null && this.agentCount(distroOf(t), p.path, cli) > 1;
        };
        return {
          pane: {
            repo,
            path: p.path,
            terms: live.length,
            // 「前回の会話を続ける」を押さずに閉じても、次に開き直したときにまた出す
            agents: live.map(cliOf),
            // CLI が動いていたディストリビューション（開き直したときに違えば、案内を出さない）
            agentDistros: live.map((t) => t.distro ?? t.resume?.distro ?? null),
            // 会話を選ぶ画面を開くか（押さずに持ち越した案内は、前に決めたものを残す）
            // 上限で残さなかったものも数える（残したものが、残さなかった会話を最後の会話として開かないように）
            agentSeveral: live.map((t) => (t.resume?.several ?? false) || several(t)),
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
    // 保存したときの添字 → 開き直したリポジトリ。状態を取る間もタブは並べ替え・閉じられるので、区画やタブが指す
    // 添字は今のタブの順ではなくここで引く（閉じられたものは開かない）。同じディストリビューション・パスのタブが
    // もうあれば（設定を読み込む前に開いたもの）、タブを足さずにそれを使う（そのタブのターミナルを残したまま 1 つにする）
    const restored: Repo[] = [];
    for (const e of entries) {
      const path = homeOf(e.distro, e.path);
      const known = this.list.find((r) => this.sameDistro(r.distro, e.distro) && r.path === path);
      if (known) {
        restored.push(known);
        continue;
      }
      this.list.push(this.newRepo(e.distro, path, homeOf(e.distro, e.selected ?? e.path)));
      restored.push(this.list[this.list.length - 1]);
    }
    const repoAt = (index: unknown): Repo | undefined => {
      const repo = typeof index === "number" ? restored[index] : undefined;
      return repo && this.find(repo.id);
    };
    // 区画に出すリポジトリの状態だけを待つ（消えた worktree を開かないように）。ほかのリポジトリの遅さで、画面が
    // 出るのを遅らせない
    for (const { id } of this.list) {
      this.restoring.set(
        id,
        this.refresh(id).then(() => void this.restoring.delete(id)),
      );
    }
    this.restoredStatus = Promise.all(this.restoring.values());
    const shown = savedRepoIndexes(saved?.root).map((i) => repoAt(i)?.id);
    if (shown.length === 0) shown.push((repoAt(active ?? 0) ?? this.list.at(0))?.id);
    await Promise.all(shown.map((id) => (id === undefined ? undefined : this.restoring.get(id))));

    const shows: { pane: Pane; saved: SavedPane }[] = [];
    // 保存したときの区画の順（左上から）→ 開き直した区画。開けなかった区画は null（フォーカスを、除いた分ずらさない）
    const bySavedIndex: (number | null)[] = [];
    // 設定ファイルの中身なので、型のとおりとは限らない。形の違う要素は開かずに除く
    const load = (node: SavedNode | null | undefined): LayoutNode | null => {
      if (typeof node !== "object" || node === null) return null;
      if ("pane" in node) {
        const saved = node.pane as SavedPane | null | undefined;
        const repo = repoAt(saved?.repo);
        if (!saved || !repo || typeof saved.path !== "string") {
          bySavedIndex.push(null);
          return null;
        }
        // 保存した後に worktree が消えていれば（一覧から消えた・フォルダだけ消えた）、メインの worktree で開く
        // （消えた場所でターミナルを開かないように。状態はこの前に取り直してある）
        const home = homeOf(repo.distro, saved.path);
        const path = this.vanished(repo, home) ? this.mainPath(repo) : home;
        const pane = this.newPane(repo.id, path);
        // worktree が消えてメインの worktree で開くときは、前の会話を続ける案内を出さない（別の場所で動いていた会話のため）
        shows.push({
          pane,
          saved: path === home ? { ...saved, path } : { ...saved, path, agents: [], agentDistros: [] },
        });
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
    // 状態を取る間にタブを押すなどして作られた区画（とそのターミナル）。上書きすると画面から消えるので、
    // 分割の向きと比率を保ったまま開き直した並びの右に足し、フォーカスもそのままにする
    const during = this.layout;
    const created = paneIds(during);
    const restoredRoot = saved?.root ? load(saved.root) : null;
    if (restoredRoot) {
      const root = during ? appendNodeRight(restoredRoot, during) : restoredRoot;
      this.layout = root;
      for (const { pane, saved: sp } of shows) this.restorePane(pane, sp, repoAt);
      this.settleResume();
      if (created.length === 0) this.focusPane(bySavedIndex[saved?.focused ?? 0] ?? paneIds(root)[0]);
    } else if (created.length === 0) {
      const repo = repoAt(active ?? 0) ?? this.list[0];
      if (repo) this.select(repo.id);
    }
  }

  /**
   * 同じ worktree で同じ CLI を前回複数動かしていたかを、開き直したすべての区画をまたいで決める（区画を分けていても、
   * それぞれが最後の会話を開いて同じ会話にならないように。案内を 1 つ閉じても、残りが開く会話を変えないよう、ここで決める）
   */
  private settleResume() {
    for (const repo of this.list) {
      for (const group of repo.groups) {
        for (const t of group.terms) {
          if (!t.resume) continue;
          const cli = t.resume.cli;
          // 前回選ぶ画面にしていたものは残す（案内を閉じてから開き直しても、残りが開く会話を変えないように）
          t.resume.several ||= group.terms.filter((u) => u.resume?.cli === cli).length > 1;
        }
      }
    }
  }

  /**
   * 保存した区画の中身を戻す。ターミナルは保存したときの数だけ開き直し（なかった区画には開かない）、
   * ファイル・差分のタブを開き直す（保存していなかった変更は戻らない）
   */
  protected restorePane(pane: Pane, saved: SavedPane, repoAt: (index: unknown) => Repo | undefined) {
    const docs = Array.isArray(saved.docs) ? saved.docs : [];
    const terms = typeof saved.terms === "number" ? Math.min(Math.max(0, saved.terms), MAX_RESTORED_TERMS) : 0;
    this.show(pane, pane.repoId, saved.path, "never");
    // 古い設定（ターミナルの数がない）や、空になってしまう区画には 1 つ開く
    const open = Math.max(terms, docs.length === 0 ? 1 : 0);
    const before = this.termsIn(pane).length;
    for (let i = before; i < open; i++) this.addTerminal(pane.id);
    // 前回エージェントを動かしていたターミナルに「前回の会話を続ける」を出す（保存したときのターミナルの順で対応させる）
    const agents = Array.isArray(saved.agents) ? saved.agents : [];
    const opened = this.termsIn(pane).slice(before);
    const distros = Array.isArray(saved.agentDistros) ? saved.agentDistros : [];
    const here = this.distroName(pane.repoId);
    opened.forEach((t, i) => {
      const cli = RESUMABLE_CLIS.find((c) => c === agents[i]);
      const was = typeof distros[i] === "string" ? distros[i] : null;
      // 前と同じディストリビューションで開くと分かるときだけ出す（別の会話の履歴を開かないように）
      const several = Array.isArray(saved.agentSeveral) && saved.agentSeveral[i] === true;
      t.resume = cli && was && here && was === here ? { cli, several, distro: was } : null;
    });
    /** 保存したタブの添字ごとの、開き直したタブ（開けなかったものは undefined） */
    const restored: (DocTab | undefined)[] = [];
    for (const d of docs) {
      const count = pane.docs.length;
      // 区画と別のリポジトリのファイル・差分は、そのリポジトリのものとして開く（指すリポジトリがなければ開かない。
      // 区画のリポジトリで開くと、別のディストリビューションの同じパスを開き、差分の破棄もそちらに効いてしまう）
      const repo = d?.repo == null ? this.find(pane.repoId) : repoAt(d.repo);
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
