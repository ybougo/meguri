import { tr } from "$lib/i18n/i18n.svelte";
import {
  AGENT_CLIS,
  agentCommand,
  CHIEF_DEST,
  forOtherWorktree,
  type AgentCli,
  type AgentTargets,
} from "$lib/domain/agent";
import type { Preferences } from "$lib/state/preferences.svelte";
import { termLabel, type Repos } from "$lib/state/repos.svelte";
import { askChoiceText } from "$lib/state/confirm.svelte";
import type { DiffBase } from "$lib/domain/changes";

/** 指示を送るのに使う Repos のところ */
export type AgentHost = Pick<
  Repos,
  "agentTargets" | "pasteToTerminal" | "startAgent" | "notify" | "chiefTermFor" | "askChief"
>;

/** 指示を送るのに使う設定のところ（最後に使った CLI） */
export type AgentPreference = Pick<Preferences, "agentCli" | "setAgentCli">;

/**
 * 差分・ファイルからの指示の送り先の候補。動いているチーフ（あれば最初に選ぶ）、worktree の動いているターミナル（エージェントが動いていないものはシェルと
 * 添える）、ほかの worktree のターミナル（worktree の名前を添える）、新しくエージェントを起動して渡すもの。
 * 最初は、エージェントが動いているターミナル（その worktree のもの、なければ選んでいる worktree のもの）があればそれ、
 * なければ最後に使った CLI を新しく起動する（シェルにそのまま貼ると、コマンドとして読まれてしまうため）
 */
export function agentTargets(
  repos: AgentHost,
  prefs: AgentPreference,
  repoId: number,
  worktree: string,
  /** 動いているチーフを最初に選ぶ（質問の欄。まとめて頼む修正は、これまでどおり担当のエージェントを選ぶ） */
  preferChief = true,
): AgentTargets {
  const { terms, preferred, others } = repos.agentTargets(repoId, worktree);
  const chief = repos.chiefTermFor(repoId);
  return {
    options: [
      ...(chief ? [{ value: CHIEF_DEST, label: tr("チーフに聞く") }] : []),
      ...terms.map((t) => ({
        value: `term:${t.id}`,
        label: t.agent ? tr("{0} に貼る", termLabel(t)) : tr("{0} に貼る（シェル）", termLabel(t)),
      })),
      ...others.map(({ term, name }) => ({
        value: `term:${term.id}`,
        label: term.agent
          ? tr("{0} に貼る（{1}）", termLabel(term), name)
          : tr("{0} に貼る（{1}・シェル）", termLabel(term), name),
        elsewhere: true,
      })),
      ...AGENT_CLIS.map((cli) => ({ value: `new:${cli}`, label: tr("新しく {0} を起動して渡す", cli) })),
    ],
    initial: chief && preferChief ? CHIEF_DEST : preferred ? `term:${preferred.id}` : `new:${prefs.agentCli}`,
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
  if (dest === CHIEF_DEST) {
    const term = repos.chiefTermFor(repoId);
    if (distro && term?.distro && term.distro !== distro) {
      repos.notify(tr("送り先のターミナルは、指示を書いたのと別のディストリビューションで動いています"), true);
      return false;
    }
    return repos.askChief(repoId, worktree, text);
  }
  if (dest.startsWith("term:")) {
    const termId = Number(dest.slice(5));
    const { terms, others } = repos.agentTargets(repoId, worktree);
    const elsewhere = others.find((o) => o.term.id === termId)?.term;
    const term = elsewhere ?? terms.find((t) => t.id === termId);
    if (distro && term?.distro && term.distro !== distro) {
      repos.notify(tr("送り先のターミナルは、指示を書いたのと別のディストリビューションで動いています"), true);
      return false;
    }
    return repos.pasteToTerminal(termId, elsewhere ? forOtherWorktree(text, worktree) : text);
  }
  const cli = AGENT_CLIS.find((c) => `new:${c}` === dest);
  if (!cli) return false;
  prefs.setAgentCli(cli);
  // 新しく起動して頼んだときは、worktree のメモが空なら依頼の要約を入れる
  const note = { path: worktree, text: summary, mode: "ifEmpty" } as const;
  return repos.startAgent(repoId, worktree, cli, agentCommand(cli, text), note, distro);
}

/**
 * worktree ごとの、頼めなかった（依頼が長すぎた・シェルを開けなかった）ときに書いた追加の指示（書き直さずに頼み直せる
 * ように。頼むものごとに別に持つ）。シェルが開いて動き出したら・キャンセルしたら消す（済んだ指示を、次に頼むときに
 * 入れておかないように。CLI が見つからない・動かせなかったときは、依頼文がターミナルに出る）
 */
const unsentNotes = {
  review: new Map<string, { text: string }>(),
  commit: new Map<string, { text: string }>(),
  pr: new Map<string, { text: string }>(),
};

/**
 * 追加の指示を覚えるときの worktree の名前。タブの id ではなくディストリビューションとパスにする（アプリを開いたまま
 * 同じリポジトリを開き直しても、書いた指示を取り出せるように）
 */
function noteKey(repos: Pick<Repos, "distroName">, repoId: number, path: string): string {
  return `${repos.distroName(repoId)}\0${path}`;
}

/**
 * 頼む CLI と追加の指示（任意）を確かめてから、start で頼む。選んだ CLI を次からの既定にする。指示は、シェルが開くまで
 * worktree ごとに残す
 */
async function askAgent<T extends string = never>(
  kind: keyof typeof unsentNotes,
  prefs: AgentPreference,
  key: string,
  message: string,
  text: { label: string; placeholder: string },
  start: (extra: string, choice: AgentCli | T, onopen: (() => void) | null) => void,
  /** CLI のほかに選べる頼み先 */
  others: { value: T; label: string }[] = [],
) {
  const notes = unsentNotes[kind];
  const initial = notes.get(key)?.text ?? "";
  notes.delete(key);
  const answer = await askChoiceText(
    message,
    {
      label: tr("頼む AI"),
      options: [...AGENT_CLIS, ...others.map((o) => o.value)],
      initial: prefs.agentCli,
      labels: Object.fromEntries(others.map((o) => [o.value, o.label])),
    },
    { ...text, initial },
    { ok: tr("頼む") },
  );
  if (!answer) return;
  const cli = AGENT_CLIS.find((c) => c === answer.choice);
  if (cli) prefs.setAgentCli(cli);
  const extra = answer.text;
  if (!extra.trim()) {
    start(extra, answer.choice, null);
    return;
  }
  // シェルが開くまでは残す。開く前にもう一度頼み直したら（同じ文でも）、そちらの分は消さない
  const pending = { text: extra };
  notes.set(key, pending);
  start(extra, answer.choice, () => {
    if (notes.get(key) === pending) notes.delete(key);
  });
}

/**
 * worktree の変更のレビューを AI に頼む。頼む CLI と追加の指示（チケットの説明や設計の URL など。任意）を確かめてから
 * 頼み、選んだ CLI を次からの既定にする。チーフを選べば、チーフがレビューの担当に渡す（動いていなければ起動する）。base は既定のブランチとの分岐点（null なら HEAD との差）、files は一覧に
 * 出ている変更の数
 */
export async function askReview(
  repos: Pick<Repos, "askToReview" | "askChiefToReview" | "distroName">,
  prefs: AgentPreference,
  repoId: number,
  path: string,
  base: DiffBase | null,
  files: number,
) {
  const what = base
    ? tr("{0} との分岐点からの変更（{1} ファイル）", base.label, files)
    : tr("コミットしていない変更（{0} ファイル）", files);
  const message = tr(
    "{0}のレビューを AI に頼みますか？\n新しいターミナルで CLI を起動して頼みます。何をどう見るかは、リポジトリの約束（AGENTS.md など）と CLI に任せます。",
    what,
  );
  const text = {
    label: tr("追加の指示（任意。チケットの説明をそのまま貼る、設計の URL やファイルのパスを書くなど）"),
    placeholder: tr("例: docs/design.md に沿っているかも見てください"),
  };
  const start = (extra: string, choice: AgentCli | typeof CHIEF_DEST, onopen: (() => void) | null) => {
    if (choice !== CHIEF_DEST) {
      repos.askToReview(repoId, path, base, extra, choice, onopen);
      return;
    }
    void repos.askChiefToReview(repoId, path, base?.rev ?? null, extra, prefs.agentCli, onopen);
  };
  await askAgent("review", prefs, noteKey(repos, repoId, path), message, text, start, [
    { value: CHIEF_DEST, label: tr("チーフ") },
  ]);
}

/**
 * worktree のコミットしていない変更のコミットを AI に頼む。分け方とメッセージは、リポジトリの約束と CLI に任せる。
 * files は一覧に出ている変更の数
 */
export async function askCommit(
  repos: Pick<Repos, "askToCommit" | "distroName">,
  prefs: AgentPreference,
  repoId: number,
  path: string,
  confirmed: { branch: string | null; head: string | null },
  files: number,
) {
  const message = tr(
    "コミットしていない変更（{0} ファイル）のコミットを AI に頼みますか？\n新しいターミナルで CLI を起動して頼みます。分け方とメッセージは、リポジトリの約束（AGENTS.md など）と CLI に任せます。",
    files,
  );
  const text = {
    label: tr("追加の指示（任意。メッセージの書き方や、含めないファイルなど）"),
    placeholder: tr("例: チケット番号 ABC-123 をメッセージに入れてください"),
  };
  await askAgent("commit", prefs, noteKey(repos, repoId, path), message, text, (extra, cli, onopen) => {
    void repos.askToCommit(repoId, path, confirmed, extra, cli, onopen);
  });
}

/**
 * worktree の branch の PR の作成を AI に頼む（push して base への PR を作る）。タイトルと説明は、リポジトリの約束と CLI に
 * 任せる。base は既定のブランチの名前（分からなければ null）
 */
export async function askPullRequest(
  repos: Pick<Repos, "askToCreatePullRequest" | "distroName">,
  prefs: AgentPreference,
  repoId: number,
  path: string,
  confirmed: { branch: string | null; head: string | null },
  base: string | null,
) {
  const message = tr(
    "branch「{0}」の PR の作成を AI に頼みますか？\n新しいターミナルで CLI を起動し、push して {1} への PR を作るよう頼みます。タイトルと説明は、リポジトリの約束（PR のテンプレートなど）と CLI に任せます。",
    confirmed.branch ?? "",
    base ?? tr("既定のブランチ"),
  );
  const text = {
    label: tr("追加の指示（任意。チケットの URL、レビュアー、draft にするかなど）"),
    placeholder: tr("例: draft で作ってください"),
  };
  await askAgent("pr", prefs, noteKey(repos, repoId, path), message, text, (extra, cli, onopen) => {
    void repos.askToCreatePullRequest(repoId, path, confirmed, base, extra, cli, onopen);
  });
}
