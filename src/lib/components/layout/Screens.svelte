<script lang="ts">
  import { onMount } from "svelte";
  import { tr } from "$lib/i18n/i18n.svelte";
  import type { DocTab, Pane, Repos } from "$lib/state/repos.svelte";
  import type { Preferences } from "$lib/state/preferences.svelte";
  import type { PaneGeometry } from "$lib/state/paneGeometry.svelte";
  import { chiefExamples } from "$lib/state/chiefExamples";
  import { agentTargets, sendToAgent } from "$lib/state/agentRequests";
  import { joinPath, relPath } from "$lib/domain/paths";
  import { AGENT_NAMES } from "$lib/domain/agent";
  import { copyableLink } from "$lib/domain/terminalText";
  import RequestView from "$lib/components/document/RequestView.svelte";
  import PaneSlot from "$lib/components/layout/PaneSlot.svelte";
  import Terminal from "$lib/components/terminal/Terminal.svelte";

  interface Props {
    /** ワークスペースの Repos。裏のワークスペース（hidden）なら何も画面に出さず、ターミナルは動かし続ける */
    repos: Repos;
    prefs: Preferences;
    geometry: PaneGeometry;
    /** ターミナルのリンクを Ctrl+クリックした */
    onopenurl: (uri: string) => void;
  }
  let { repos, prefs, geometry, onopenurl }: Props = $props();

  /**
   * ファイルの指示をためる先（リポジトリと worktree）。ファイルがリポジトリの worktree の中にあればそこ、外にあれば
   * 区画の worktree（git のリポジトリのときだけ。ためたものは変更の一覧から送るので、git でないと取り出せない）
   */
  function queueTarget(d: DocTab, p: Pane): { repoId: number; worktree: string } | null {
    // 区画と別のディストリビューションのファイルはためない（区画の変更の一覧に出ず、区画の CLI に別の場所のファイルの
    // 中身を渡さないように）
    if (repos.distroName(d.repoId) !== repos.distroName(p.repoId)) return null;
    const inside = repos.worktreeOf(d.repoId, d.path);
    if (inside !== null) return { repoId: d.repoId, worktree: inside };
    return repos.find(p.repoId)?.status?.kind === "repo" ? { repoId: p.repoId, worktree: p.path } : null;
  }
  /**
   * ファイルと差分の表示。エディタ（CodeMirror）が大きく、起動して最初の画面を出すのには要らないので、画面を出してから
   * 読み込む
   */
  let views = $state.raw<Awaited<ReturnType<typeof loadViews>> | null>(null);
  async function loadViews() {
    const [file, diff] = await Promise.all([
      import("$lib/components/document/FileView.svelte"),
      import("$lib/components/document/DiffView.svelte"),
    ]);
    return { FileView: file.default, DiffView: diff.default };
  }
  onMount(() => {
    loadViews().then(
      (v) => (views = v),
      (e: unknown) => repos.notifyError(tr("ファイルと差分の表示を読み込めません"), e),
    );
  });

  /** 区画ごとのファイル・差分のタブ（タブの id で並べる） */
  const docEntries = $derived(repos.panes.flatMap((p) => p.docs.map((d) => ({ p, d }))));
</script>

<!--
  ターミナルとファイル・差分を、区画の中に置かずにここ（右側全体に重ねた層）に置き、画面に出すものだけを区画の本体の
  位置に重ねる。区画を分けたり移したりしても作り直さないので、裏でもシェルは動き続け、保存していない変更も消えない
-->
<div class="screens">
  {#each repos.list as r (r.id)}
    {#each r.groups as g (g.path)}
      {#each g.terms as t (t.id)}
        {@const rect = t.pane != null && repos.visible(t) ? geometry.bodyRects[t.pane] : undefined}
        <PaneSlot {rect} onactivate={() => repos.focusPane(t.pane)}>
          <Terminal
            cwd={g.path}
            distro={t.pinnedDistro ?? r.distro}
            active={rect != null}
            focused={rect != null && t.pane === repos.focusedPaneId}
            focusRequest={t.focusRequest}
            pasteRequest={t.paste}
            onpasted={() => (t.paste = null)}
            onpasteimage={() => repos.clipboardImage(t.id)}
            onpasteskipped={(text) =>
              repos.notify(
                tr("画像を置いている間にキーを押した・ターミナルを切り替えたので、パスを貼りませんでした: {0}", text),
                true,
              )}
            fontSize={prefs.terminalFontSize}
            ontitle={(title) => repos.setTitle(r.id, g.path, t.id, title)}
            onoutput={(at, hidden) => repos.markOutput(r.id, g.path, t.id, at, hidden)}
            onlink={(uri) => {
              const link = copyableLink(uri);
              if (link) void repos.copy(link, tr("リンク"));
            }}
            onprompt={() => repos.markPrompt(r.id, g.path, t.id)}
            {onopenurl}
            onstatusquery={() => repos.markStatusQuery(r.id, g.path, t.id)}
            onstatus={(s, seen) => repos.setStatus(r.id, g.path, t.id, s, seen)}
            onexit={() => repos.markExited(r.id, g.path, t.id)}
            onopen={(distro) => repos.setTermDistro(r.id, g.path, t.id, distro)}
            onhide={() => repos.markHidden(r.id, g.path, t.id)}
            ontouch={() => repos.markTouched(r.id, g.path, t.id)}
            hookState={t.hookState}
            oninput={(draft) => repos.markDraft(r.id, g.path, t.id, draft)}
            resumeLabel={t.resume && !t.resume.pending ? AGENT_NAMES[t.resume.cli] : null}
            onresume={() => repos.resumeAgent(t.id)}
            ondismissresume={() => repos.dismissResume(t.id)}
            examples={rect ? chiefExamples(repos, r, t) : []}
            onexample={(text) => repos.pasteToTerminal(t.id, text)}
            startupCommand={t.command}
          />
        </PaneSlot>
      {/each}
    {/each}
  {/each}
  <!-- ファイル・差分は、区画をまたいでも同じタブの部品を使い続けるよう、タブで並べる（タブを別の区画へ動かしても、
       編集中の内容を作り直さないように） -->
  {#each docEntries as { p, d } (d.id)}
    {@const rect = !repos.hidden && p.activeDocId === d.id ? geometry.bodyRects[p.id] : undefined}
    <PaneSlot {rect} onactivate={() => repos.focusPane(p.id)}>
      {#if d.kind === "request"}
        <RequestView {repos} key={d.path} active={rect != null} />
      {:else if views === null}
        <!-- 読み込むまでは空のまま -->
      {:else if d.kind === "file"}
        <views.FileView
          distro={repos.distroName(d.repoId)}
          path={d.path}
          label={relPath(p.path, d.path)}
          line={d.line}
          reveal={d.reveal}
          find={d.find}
          fileFind={p.fileFind}
          onfilefind={(query) => (p.fileFind = query)}
          head={repos.headOf(d.repoId, d.path)}
          onmissing={() => void repos.openMissing(d.id, repos.headOf(d.repoId, d.path))}
          agentTargets={() => agentTargets(repos, prefs, d.repoId, repos.fileWorktree(d, p))}
          notePath={relPath(repos.fileWorktree(d, p), d.path)}
          onagent={(text, dest, summary) =>
            sendToAgent(repos, prefs, d.repoId, repos.fileWorktree(d, p), { text, summary }, dest)}
          onqueue={queueTarget(d, p)
            ? (ref, comment, dest) => {
                const t = queueTarget(d, p);
                if (!t) return;
                // ためる先が送り先の候補を出した worktree と違えば（別のリポジトリの区画で開いたファイルなど）、送り先は
                // ためる先の候補にないので覚えない
                const same = t.repoId === d.repoId && t.worktree === repos.fileWorktree(d, p);
                repos.queueReview(t.repoId, t.worktree, ref, comment, same ? dest : null);
              }
            : undefined}
          active={rect != null}
          oncopy={(text, what) => void repos.copy(text, what)}
          ondirty={(dirty) => repos.setDocDirty(d.id, dirty)}
          onsaved={(written) => repos.markSaved(d.repoId, written)}
          onreal={(real) => repos.setDocReal(d.id, real)}
        />
      {:else}
        <views.DiffView
          initialMode={prefs.diffMode}
          savedTick={repos.savedTick}
          distro={repos.distroName(d.repoId)}
          gitDistro={repos.find(d.repoId)?.distro ?? null}
          worktree={d.worktree}
          path={d.path}
          orig={d.orig}
          status={d.status}
          headCommit={repos.headCommitOf(d.repoId, d.worktree)}
          base={d.base}
          active={rect != null}
          onopen={() => repos.openFile(joinPath(d.worktree, d.path), null, false, d.repoId)}
          ondiscard={() =>
            repos.discard(d.repoId, d.worktree, {
              path: d.path,
              orig: d.orig,
              kind: d.status,
              staged: false,
              display_only: false,
              submodule: false,
            })}
          agentTargets={() => agentTargets(repos, prefs, d.repoId, d.worktree)}
          onagent={(text, dest, summary) => sendToAgent(repos, prefs, d.repoId, d.worktree, { text, summary }, dest)}
          onqueue={repos.distroName(d.repoId) === repos.distroName(p.repoId)
            ? (ref, comment, dest) => repos.queueReview(d.repoId, d.worktree, ref, comment, dest)
            : undefined}
          onmode={(mode) => prefs.setDiffMode(mode)}
        />
      {/if}
    </PaneSlot>
  {/each}
</div>

<style>
  /* 区画の見出しの操作を邪魔しないよう、ターミナル以外は素通しにする */
  .screens {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
</style>
