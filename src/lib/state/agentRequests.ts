import { tr } from "$lib/i18n/i18n.svelte";
import { AGENT_CLIS, agentCommand, type AgentTargets } from "$lib/domain/agent";
import type { Preferences } from "$lib/state/preferences.svelte";
import { termLabel, type Repos } from "$lib/state/repos.svelte";

/** 指示を送るのに使う Repos のところ */
export type AgentHost = Pick<Repos, "agentTargets" | "pasteToTerminal" | "startAgent" | "notify">;

/** 指示を送るのに使う設定のところ（最後に使った CLI） */
export type AgentPreference = Pick<Preferences, "agentCli" | "setAgentCli">;

/**
 * 差分・ファイルからの指示の送り先の候補。worktree の動いているターミナル（エージェントが動いていないものはシェルと
 * 添える）と、新しくエージェントを起動して渡すもの。最初は、エージェントが動いているターミナルがあればそれ、
 * なければ最後に使った CLI を新しく起動する（シェルにそのまま貼ると、コマンドとして読まれてしまうため）
 */
export function agentTargets(repos: AgentHost, prefs: AgentPreference, repoId: number, worktree: string): AgentTargets {
  const { terms, preferred } = repos.agentTargets(repoId, worktree);
  return {
    options: [
      ...terms.map((t) => ({
        value: `term:${t.id}`,
        label: t.agent ? tr("{0} に貼る", termLabel(t)) : tr("{0} に貼る（シェル）", termLabel(t)),
      })),
      ...AGENT_CLIS.map((cli) => ({ value: `new:${cli}`, label: tr("新しく {0} を起動して渡す", cli) })),
    ],
    initial: preferred ? `term:${preferred.id}` : `new:${prefs.agentCli}`,
  };
}

/**
 * 指示を送る（dest は agentTargets の value）。新しく起動したときは、その CLI を次からの既定にし、worktree のメモが
 * 空なら要約（summary）を入れる。送れたら true（送り先のターミナルが閉じていた・起動できなかったときは false）
 */
export function sendToAgent(
  repos: AgentHost,
  prefs: AgentPreference,
  repoId: number,
  worktree: string,
  { text, summary }: { text: string; summary: string },
  dest: string,
  /** 指示を書いたときのディストリビューション。分かれば、ほかのディストリビューションで動く CLI には渡さない */
  distro: string | null = null,
): boolean {
  if (dest.startsWith("term:")) {
    const termId = Number(dest.slice(5));
    const term = repos.agentTargets(repoId, worktree).terms.find((t) => t.id === termId);
    if (distro && term?.distro && term.distro !== distro) {
      repos.notify(tr("送り先のターミナルは、指示を書いたのと別のディストリビューションで動いています"), true);
      return false;
    }
    return repos.pasteToTerminal(termId, text);
  }
  const cli = AGENT_CLIS.find((c) => `new:${c}` === dest);
  if (!cli) return false;
  prefs.setAgentCli(cli);
  // 新しく起動して頼んだときは、worktree のメモが空なら依頼の要約を入れる
  const note = { path: worktree, text: summary, mode: "ifEmpty" } as const;
  return repos.startAgent(repoId, worktree, cli, agentCommand(cli, text), note, distro);
}
