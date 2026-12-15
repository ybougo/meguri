/**
 * ターミナルで動かす AI の CLI に作業を頼む（新しいターミナルを開き、依頼文を引数にして起動する）。
 * どちらも `<cli> "依頼文"` で対話の画面を開き、依頼文を最初の入力として受け取る。
 */

export type AgentCli = "claude" | "codex";

export const AGENT_CLIS: AgentCli[] = ["claude", "codex"];

/** 依頼文に並べるファイルの数（多いときは残りを数だけ書く） */
const MAX_FILES = 20;

/** シェルに打ち込むコマンド。依頼文は 1 行にして単一引用符で囲む（中の `'` は `'\''` にする） */
export function agentCommand(cli: AgentCli, prompt: string): string {
  const line = prompt.replace(/\s*\n\s*/g, " ").trim();
  return `${cli} '${line.replaceAll("'", `'\\''`)}'`;
}

/** conflict したファイルの並び（多ければ残りは数だけ） */
function fileList(files: string[]): string {
  const shown = files.slice(0, MAX_FILES).join(", ");
  return files.length > MAX_FILES ? `${shown} ほか ${files.length - MAX_FILES} 件` : shown;
}

/**
 * conflict の解決を頼む依頼文。stash は、アプリで pop して conflict したときに git が残した stash（なければ null）。
 * pop の conflict なら、直した後に index から外して stash を drop するところまで頼む。
 * それ以外（merge・rebase など）は、確認を取らずに --continue で最後まで進めてもらう
 */
export function conflictPrompt(files: string[], stash: { hash: string; subject: string } | null): string {
  const fix = "conflict の印（<<<<<<< ======= >>>>>>>）を取り除き、両方の変更の意図が残るように直してください。";
  if (stash) {
    return (
      `git stash pop で conflict しました（pop した stash: ${stash.subject}、コミット ${stash.hash.slice(0, 10)}）。` +
      `conflict しているファイル: ${fileList(files)}。${fix}` +
      "直したら git restore --staged で index から外し（コミットはしない）、" +
      "git stash list でこの stash を探して git stash drop で消してください。終わったら、どう直したかを短く教えてください。"
    );
  }
  return (
    `この worktree で conflict しています。conflict しているファイル: ${fileList(files)}。` +
    `git status で merge・rebase・cherry-pick などの途中かを確かめてから、${fix}` +
    "直したファイルは git add し、途中の操作は確認を取らずに --continue で最後まで進めてください" +
    "（エディタが開いて止まらないよう GIT_EDITOR=true を付け、メッセージは git が用意したものを使う。" +
    "rebase の途中でまた conflict したら、同じように直して続ける）。終わったら、どう直したかを短く教えてください。"
  );
}
