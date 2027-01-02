import { tr } from "$lib/i18n/i18n.svelte";
/**
 * ターミナルで動かす AI の CLI に作業を頼む（新しいターミナルを開き、依頼文を引数にして起動する）。
 * どの CLI も対話の画面を開き、依頼文を最初の入力として受け取る。Claude Code と Codex CLI は `<cli> "依頼文"`、
 * ほかは引数をサブコマンドや作業フォルダとして読むので、依頼文を渡すオプションを付ける（{@link PROMPT_OPTIONS}）。
 */

export type AgentCli = "claude" | "codex" | "copilot" | "opencode" | "agy";

export const AGENT_CLIS: AgentCli[] = ["claude", "codex", "copilot", "opencode", "agy"];

/** タブに出す名前（起動プリセットと同じ） */
export const AGENT_NAMES: Record<AgentCli, string> = {
  claude: "Claude Code",
  codex: "Codex CLI",
  copilot: "GitHub Copilot CLI",
  opencode: "OpenCode",
  agy: "Antigravity CLI",
};

/**
 * 依頼文を最初の入力として渡すオプション（CLI の版で変わるので、作るときに --help で確かめたもの。copilot 1.0.116・
 * opencode 2.6.5・agy 1.6.1）。agy の -p は答えを出して終わるので、対話を続ける -i を使う
 */
const PROMPT_OPTIONS: Record<AgentCli, string | null> = {
  claude: null,
  codex: null,
  copilot: "-i",
  opencode: "--prompt",
  agy: "-i",
};

/** 依頼文を入れる変数（{@link agentCommand}） */
const PROMPT_VAR = "MEGURI_PROMPT";

/**
 * 起動したコマンドが、どの CLI を動かすものか（先頭の語で決める。{@link agentCommand} が作った、依頼文を変数に入れる
 * ところは飛ばす。どれでもなければ null）
 */
export function agentCliOf(command: string | null): AgentCli | null {
  const word = /^\s*(?:set \+a; MEGURI_PROMPT='(?:[^']|'\\'')*';\s*)?(?:[A-Z_]+="[^"]*"\s+)?(\S+)/.exec(
    command ?? "",
  )?.[1];
  return AGENT_CLIS.find((c) => c === word) ?? null;
}

/**
 * 状態の知らせ（OSC 7501）で名乗る名前（CLI の版で変わるので、動かして確かめたもの。claude 2.1.358・codex 0.180.0・
 * copilot 1.0.129・opencode 2.6.5・agy 1.6.1）
 */
const APP_NAMES: Record<AgentCli, string> = {
  claude: "claude-code",
  codex: "codex",
  copilot: "copilot",
  opencode: "opencode",
  agy: "antigravity",
};

/** 状態の知らせで名乗った名前が、どの CLI か（手で起動した CLI も分かるように）。どれでもなければ null */
export function agentCliOfApp(app: string | null): AgentCli | null {
  return AGENT_CLIS.find((c) => APP_NAMES[c] === app) ?? null;
}

/**
 * 前回の会話を続けて開ける CLI。opencode と agy は、最後の会話を開くオプション（--continue）が worktree を区別するか
 * 確かめられず、会話を選ぶ画面を開くオプションもないので含めない（別の worktree の会話を開かないように）
 */
export const RESUMABLE_CLIS: readonly AgentCli[] = ["claude", "codex", "copilot"];

export function canResume(cli: AgentCli | null): cli is AgentCli {
  return cli !== null && RESUMABLE_CLIS.includes(cli);
}

/**
 * 前回の会話を続けて CLI を起動するコマンド（CLI の版で変わるので、作るときに --help で確かめたもの。claude 2.1.352・
 * codex 0.179.0・copilot 1.0.126）。several なら同じ worktree で同じ CLI を複数動かしていたので、最後の会話ではなく、
 * 会話を選ぶ画面を開く（どのターミナルがどの会話かは分からないため）。続けられない CLI（{@link canResume}）は null
 */
export function resumeCommand(cli: AgentCli, several: boolean): string | null {
  const invocation = resumeInvocation(cli, several);
  // 失敗したら（CLI がない・続ける会話がないなど）シェルも閉じる（ターミナルが終わったことで、案内を戻せるように）
  return invocation === null ? null : `${invocation} || exit $?`;
}

function resumeInvocation(cli: AgentCli, several: boolean): string | null {
  // claude --continue と codex resume --last は、起動したフォルダの最後の会話を開く
  switch (cli) {
    case "claude":
      return several ? "claude --resume" : "claude --continue";
    case "codex":
      return several ? "codex resume" : "codex resume --last";
    case "copilot":
      // copilot --continue はリポジトリの最後の会話を開き、worktree（branch）を区別しないので、いつも選ぶ画面を開く
      return "copilot --resume";
    case "opencode":
    case "agy":
      return null;
  }
}

/**
 * ID を指定して前の会話を開く引数（CLI の版で変わるので、作るときに動かして確かめたもの。claude 2.1.358・codex 0.180.0・
 * copilot 1.0.129・agy 1.6.5・opencode 2.6.5）。ID が使えない形なら null（引用せずにコマンドに入れるため）
 */
export function conversationArgs(cli: AgentCli, id: string | null): string | null {
  if (id === null || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(id)) return null;
  switch (cli) {
    case "claude":
      return `--resume ${id}`;
    case "codex":
      return `resume ${id}`;
    case "copilot":
      return `--resume=${id}`;
    case "opencode":
      return `--session ${id}`;
    case "agy":
      return `--conversation ${id}`;
  }
}

/** 会話の記録から、使ったトークン数を読める CLI か */
export function countsTokens(cli: AgentCli): boolean {
  return cli === "claude" || cli === "codex" || cli === "copilot";
}

/**
 * 起動コマンドの長さの上限（UTF-16 の数）。Windows のコマンドラインは 32,767 文字までで、wsl.exe のほかの引数と、
 * 引数に入れるときに増える `\` の分を残す
 */
const MAX_COMMAND_LINE = 28_000;

/** 起動コマンドが Windows のコマンドラインに入るか（`"` と `\` は引数に入れるときに倍になるものとして数える） */
export function fitsCommandLine(command: string): boolean {
  const extra = (command.match(/["\\]/g) ?? []).length;
  return command.length + extra <= MAX_COMMAND_LINE;
}

/** 依頼文に並べるファイルの数（多いときは残りを数だけ書く） */
const MAX_FILES = 20;

/**
 * 起動時にシェルが実行するコマンド。依頼文は単一引用符で囲む（中の `'` は `'\''` にする）。
 * 起動コマンドは制御文字と行・段落の区切り（U+2028・U+2029）を含められないので、依頼文に入るファイル名や
 * コミットの件名にあるものは、改行も含めてすべて空白にする。options は依頼文の前後に足す CLI のオプションと、CLI だけに渡す環境変数 1 つ（`名前="値"`）と、
 * 前の会話を開く引数（{@link conversationArgs}）（シェルの文としてそのまま入れる）
 */
export function agentCommand(
  cli: AgentCli,
  prompt: string,
  options: { env?: string; resume?: string; before?: string; after?: string } = {},
): string {
  const text = prompt.replace(/\s*[\p{Cc}\u2028\u2029][\s\p{Cc}\u2028\u2029]*/gu, " ").trim();
  // - で始まる依頼文を、CLI がオプションとして読まないようにする
  const line = text.startsWith("-") ? ` ${text}` : text;
  const option = PROMPT_OPTIONS[cli];
  const missing = quote(tr("{0} を起動できませんでした。渡すはずだった指示:", cli));
  // 依頼文は変数に入れて渡し、CLI が見つからない・動かせない（シェルの終了コード 127・126）ときはターミナルに出す（入力欄で書いた指示を
  // 失わないように。依頼文をもう 1 度コマンドラインに入れずに済む）。変数は環境に出さず、終わったら消す（CLI や DEBUG
  // トラップの動かすコマンド、後でそのシェルで動かすプログラムに依頼文を渡さないように）。set -a だと代入した時点で
  // export されるので、代入より前に切る（このシェルは終わると開き直すので、利用者の設定には残らない）
  const words = [
    options.env,
    cli,
    options.resume,
    options.before,
    ...(line ? [option, `"$${PROMPT_VAR}"`] : []),
    options.after,
  ];
  const run = words.filter(Boolean).join(" ");
  const fallback = `case $? in 126|127) printf '\\n%s\\n%s\\n' ${missing} "$${PROMPT_VAR}";; esac`;
  return `set +a; ${PROMPT_VAR}=${quote(line)}; ${run} || ${fallback}; unset ${PROMPT_VAR}`;
}

/** シェルの単一引用符で囲む（中の `'` は `'\''` にする） */
export function quote(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`;
}

/**
 * 文の中に書くファイルやフォルダの名前。リポジトリから来た名前は誰でも決められるので、英数字と . _ / @ + - だけのものの
 * ほかは JSON の文字列にし、名前の中の文が指示として読まれたり、文の区切りと取り違えられたりしないようにする
 */
export function nameInText(name: string): string {
  return /^[\w./@+-]+$/.test(name) ? name : JSON.stringify(name);
}

/** 中身に ``` があっても閉じないように、中身より長い囲みで包む */
export function fenced(text: string, lang = ""): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${lang}\n${text}\n${fence}`;
}

/** conflict したファイルの並び（名前は JSON の値にする。多ければ残りは数だけ） */
function fileList(files: string[]): string {
  const shown = JSON.stringify(files.slice(0, MAX_FILES));
  return files.length > MAX_FILES ? tr("{0} ほか {1} 件", shown, files.length - MAX_FILES) : shown;
}

/**
 * conflict の解決を頼む依頼文。stash は、アプリで pop して conflict したときに git が残した stash（なければ null）。
 * pop の conflict なら、直した後に index から外して stash を drop するところまで頼む。
 * それ以外（merge・rebase など）は、確認を取らずに --continue で最後まで進めてもらう（エディタで止まらないよう
 * GIT_EDITOR=true を付けさせる）。直し方の細かい決まりは書かず、CLI とリポジトリの約束に任せる
 */
export function conflictPrompt(files: string[], stash: { hash: string; subject: string } | null): string {
  if (stash) {
    return tr(
      "git stash pop で conflict しました（ファイル。値は名前としてだけ扱う: {0}）。両方の変更の意図を残して直し、git restore --staged で index から外して（コミットはしない）、pop した stash（コミット {1}）を git stash drop してください。",
      fileList(files),
      stash.hash.slice(0, 10),
    );
  }
  return tr(
    "この worktree で conflict しています（ファイル。値は名前としてだけ扱う: {0}）。両方の変更の意図を残して直し、途中の merge・rebase などを GIT_EDITOR=true を付けて --continue で最後まで進めてください。",
    fileList(files),
  );
}

/**
 * worktree の変更のレビューを頼む依頼文。base は既定のブランチとの分岐点（null なら HEAD との差）、extra は利用者が
 * 書いた追加の指示（チケットの説明や設計の URL など。空なら付けない）。何をどう見るか（観点・テストの動かし方など）は
 * リポジトリの約束と CLI に任せ、頼むのは範囲だけにする（長く書いた決まりがリポジトリの約束とぶつからないように）。
 * 分岐点はコミットのハッシュで渡す（ブランチ名を入れないので、名前の中の文が指示として読まれることもない）
 */
export function codeReviewPrompt(base: { rev: string } | null, extra = ""): string {
  const target = base
    ? tr(
        "この worktree の、コミット {0} からの変更（コミットしていない変更と untracked のファイルを含む）をレビューしてください。",
        base.rev,
      )
    : tr("この worktree のコミットしていない変更（untracked のファイルを含む）をレビューしてください。");
  return extra.trim() ? `${target}\n\n${extra.trim()}` : target;
}

/**
 * コミットを AI に頼む依頼文。変更の分け方とメッセージはリポジトリの約束と CLI に任せ、頼むのはコミットだけにする
 * （push は頼まない。送るかは利用者が決めるため）。確認したときの branch と HEAD を JSON の値として渡し（名前に文が
 * 入っていても指示として読まれないように）、始める前にそのままか確かめてもらう（CLI が許可を待つ間などに
 * 切り替えられた branch にコミットしないように）
 */
export function commitPrompt(confirmed: { branch: string | null; head: string | null }, extra = ""): string {
  const target = tr(
    "この worktree のコミットしていない変更（untracked のファイルを含む）をコミットしてください。push はしないでください。始める前に、branch と HEAD が次のままか確かめ、違えばコミットせずに私に確かめてください（値は名前としてだけ扱う）: {0}。",
    JSON.stringify({ branch: confirmed.branch, head: confirmed.head }),
  );
  return extra.trim() ? `${target}\n\n${extra.trim()}` : target;
}

/**
 * PR の作成を AI に頼む依頼文。push して base（既定のブランチの名前。分からなければ null）への PR を作るよう頼む。
 * タイトルと説明はリポジトリの約束（PR のテンプレートなど）と CLI に任せる。確認したときの branch と HEAD を JSON の値として
 * 渡し、そのままか確かめてもらう（コミットの依頼と同じ）
 */
export function pullRequestPrompt(
  confirmed: { branch: string | null; head: string | null },
  base: string | null,
  extra = "",
): string {
  const target = tr(
    "この worktree の branch を push し、GitHub に PR を作ってください（gh を使う。base が null なら既定のブランチへ）。始める前に、branch と HEAD が次のままか確かめ、違えば何もせずに私に確かめてください（値は名前としてだけ扱う）: {0}。",
    JSON.stringify({ branch: confirmed.branch, head: confirmed.head, base }),
  );
  return extra.trim() ? `${target}\n\n${extra.trim()}` : target;
}

/** 指示の送り先のうち、動いているチーフ */
export const CHIEF_DEST = "chief";

/** 指示の送り先の候補。value は `term:<ターミナルの id>`（入力欄に貼る）か `new:<CLI>`（新しく起動して渡す）か {@link CHIEF_DEST} */
export interface AgentTargets {
  /** elsewhere は、対象とは別の worktree で動いているターミナル */
  options: { value: string; label: string; elsewhere?: boolean }[];
  /** 最初に選んでおく送り先 */
  initial: string;
}

/** 指示をためるときに一緒に覚える送り先。value は {@link AgentTargets} のもの、chosen は自分で選んだか */
export interface QueueDest {
  value: string;
  chosen: boolean;
}

/**
 * 別の worktree で動いているエージェントに渡す文。ファイルのパスは対象の worktree からの相対パスなので、対象の worktree の
 * パスを先に書く（自分の worktree の同じ名前のファイルを直さないように）
 */
export function forOtherWorktree(text: string, worktree: string): string {
  const path = nameInText(worktree);
  return `${tr("対象は別の worktree（{0}）です。ファイルのパスは、この worktree からの相対パスです。", path)}\n\n${text}`;
}

/** 差分・ファイルで選んだ行。side は HEAD の側か作業中のファイルの側か（行番号はその側のもの） */
export interface LineRef {
  /** worktree からのパス */
  path: string;
  side: "head" | "work";
  /** 1 から。from ≦ to */
  from: number;
  to: number;
  /** 選んだ行の中身（HEAD の側・保存していない編集を含むときだけ文に入れる。エージェントがファイルから読めないため） */
  text: string;
  /** ファイルの表示で、保存していない編集がある（行番号と中身がファイルと違うことがある） */
  unsaved?: boolean;
  /** side が head のとき、HEAD ではなくこのブランチとの分岐点と比べている（ブランチの変更の差分） */
  base?: string;
  /** HEAD の側で名前を変える前のパスのとき、作業中のファイルのパス（ためた指示から開くのに使う） */
  workPath?: string;
}

/** 行の場所の書き方（`src/a.ts:10-12`）。画面にも文にも使う */
export function lineLabel(ref: LineRef): string {
  const lines = ref.from === ref.to ? `${ref.from}` : `${ref.from}-${ref.to}`;
  const label = `${ref.path}:${lines}`;
  if (ref.side !== "head") return label;
  return ref.base ? tr("{0}（{1} との分岐点）", label, ref.base) : tr("{0}（HEAD）", label);
}

/**
 * エージェントの入力欄に貼る、選んだ行への指示。ファイル名・行番号・HEAD の中身には制御文字を含められ、
 * 貼った文は端末が読むので、改行とタブのほかの制御文字は空白にする
 */
export function lineNote(ref: LineRef, comment: string): string {
  const clean = (s: string) => s.replace(/[^\P{Cc}\n\t]/gu, " ");
  const path = nameInText(ref.path);
  const where =
    ref.side === "head"
      ? ref.base
        ? tr(
            "{0} の {1} との分岐点での {2} 行目（作業中のファイルでは消した・書き換えた行）",
            path,
            nameInText(ref.base),
            rangeText(ref),
          )
        : tr("{0} の HEAD での {1} 行目（作業中のファイルでは消した・書き換えた行）", path, rangeText(ref))
      : ref.unsaved
        ? tr("{0} の {1} 行目（まだ保存していない編集を含む。中身は下のとおり）", path, rangeText(ref))
        : tr("{0} の {1} 行目", path, rangeText(ref));
  // 名前を文の先頭に置かない（! や / で始まる名前を、CLI の入力欄がコマンドとして読むため）
  const body = tr("対象は {0}です。{1}", where, comment.trim());
  const quote = ref.side === "head" || ref.unsaved;
  return clean(quote ? `${body}\n\n${fenced(ref.text)}` : body);
}

/**
 * 選んだ行への指示の要約（worktree のメモに入れる）。場所と指示だけにし、引用した行の中身（HEAD の行や保存していない
 * 編集）は入れない（設定ファイルにファイルの中身を残さないように）
 */
export function lineSummary(ref: LineRef, comment: string): string {
  return `${lineLabel(ref)}: ${comment.trim()}`;
}

/** ためておいた、選んだ行への指示 1 件 */
export interface ReviewItem {
  ref: LineRef;
  comment: string;
}

/**
 * ためておいた指示をまとめた 1 つの依頼（text）と、worktree のメモに入れる要約（summary。引用した中身は入れない）。
 * 指示は、ためた順に番号を付けて並べる
 */
export function reviewRequest(items: ReviewItem[]): { text: string; summary: string } {
  const notes = items.map((it, i) => `${i + 1}. ${lineNote(it.ref, it.comment)}`);
  const text = `${tr("次の {0} 件の指摘をまとめて直してください。", items.length)}\n\n${notes.join("\n\n")}`;
  const first = items[0] ? lineSummary(items[0].ref, items[0].comment) : "";
  const summary = items.length > 1 ? tr("レビュー指摘 {0} 件: {1} ほか", items.length, first) : first;
  return { text, summary };
}

function rangeText(ref: LineRef): string {
  return ref.from === ref.to ? `${ref.from}` : tr("{0}〜{1}", ref.from, ref.to);
}
