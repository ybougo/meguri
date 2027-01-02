import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { AGENT_CLIS, agentCliOf, agentCommand } from "$lib/domain/agent";

/**
 * 起動コマンドを、アプリと同じく bash の `eval -- "$1"` で動かし、CLI に届く最初の引数を返す
 * （CLI の代わりに、受け取った引数をそのまま出す関数を置く）
 */
function firstArgument(command: string): string {
  const script =
    'claude() { printf "%s" "$1"; }; copilot() { printf "%s" "$2"; }; opencode() { printf "%s" "$2"; }; agy() { printf "%s" "$2"; }; builtin eval -- "$1"';
  return execFileSync("bash", ["--noprofile", "--norc", "-c", script, "meguri", command], { encoding: "utf8" });
}

describe("エージェントの起動コマンド", () => {
  it("記号を含む依頼文も、そのまま 1 つの引数で渡る", () => {
    const prompt = `It's "quoted" $HOME \`date\` !! \\ ; rm -rf / && echo 日本語`;
    expect(firstArgument(agentCommand("claude", prompt))).toBe(prompt);
    expect(firstArgument(agentCommand("copilot", prompt))).toBe(prompt);
    expect(firstArgument(agentCommand("opencode", prompt))).toBe(prompt);
    expect(firstArgument(agentCommand("agy", prompt))).toBe(prompt);
  });

  it("依頼文を渡すオプションを CLI ごとに付ける", () => {
    expect(agentCommand("claude", "x")).toMatch(/^set \+a; MEGURI_PROMPT='x'; claude "\$MEGURI_PROMPT" \|\| /);
    expect(agentCommand("copilot", "x")).toMatch(/; copilot -i "\$MEGURI_PROMPT" \|\| /);
    expect(agentCommand("opencode", "x")).toMatch(/; opencode --prompt "\$MEGURI_PROMPT" \|\| /);
    expect(agentCommand("agy", "x")).toMatch(/; agy -i "\$MEGURI_PROMPT" \|\| /);
    for (const cli of AGENT_CLIS) expect(agentCliOf(agentCommand(cli, "it's; claude"))).toBe(cli);
  });

  it("CLI が見つからないときは、依頼文をターミナルに出す（CLI が失敗しただけなら出さない）", () => {
    const prompt = `It's "quoted" $HOME`;
    const run = (defs: string) =>
      execFileSync(
        "bash",
        ["--noprofile", "--norc", "-c", `${defs} builtin eval -- "$1"; true`, "meguri", agentCommand("agy", prompt)],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        },
      );
    expect(run("PATH=/nonexistent;")).toContain(`\n${prompt}\n`);
    expect(run("agy() { return 1; };")).toBe("");
    // set -a でも、CLI と後のシェルに依頼文を環境変数で渡さない
    expect(run("set -a; agy() { env | grep -c ^MEGURI_PROMPT=; };")).toBe("0\n");
    // set -a と DEBUG トラップを合わせても、トラップの動かすコマンドに依頼文を環境変数で渡さない
    expect(run("set -a; trap 'env | grep -q ^MEGURI_PROMPT= && echo leaked' DEBUG; agy() { :; };")).toBe("");
    // DEBUG トラップ（bash-preexec など）があっても、依頼文を出せる
    expect(run("trap 'true x y' DEBUG; PATH=/nonexistent;")).toContain(`\n${prompt}\n`);
  });

  it("制御文字と行の区切りは空白にして 1 行にする", () => {
    const command = agentCommand("claude", "a\nb\r\n\tc\u2028d\u0007e");
    expect(command).not.toMatch(/[\p{Cc}\u2028\u2029]/u);
    expect(firstArgument(command)).toBe("a b c d e");
  });
});
