import { tr } from "$lib/i18n/i18n.svelte";
import { AGENT_CLIS, fenced, quote, type AgentCli, type LineRef } from "$lib/domain/agent";

/**
 * チーフ（利用者の窓口になり、作業を分けて担当に任せるエージェント）との受け渡しの形と、渡す文。
 * チーフと担当は、それぞれの受け渡しのフォルダにスクリプトで作業案や報告を置く（中身は crates/meguri-core/src/chief.rs）
 */

export type ChiefRole = "implement" | "investigate" | "qa" | "review";

const ROLES: readonly ChiefRole[] = ["implement", "investigate", "qa", "review"];

/** 1 つの作業案に入れられる担当の数（誤って、たくさんの CLI を起動しないように） */
const MAX_WORKERS = 8;

/** 作業案の担当 1 人分 */
export interface PlanWorker {
  /** 依頼の中で重ならない名前（英数字と - _） */
  name: string;
  role: ChiefRole;
  /** 作業する worktree の絶対パス */
  worktree: string;
  /** worktree のリポジトリ（メインの worktree のパス）。作業案に書いていなければ null（worktree から決める） */
  repo: string | null;
  /** まだない worktree で、承認の後にチーフが作る */
  create: boolean;
  branch: string | null;
  /** 起動する CLI。null ならチーフと同じもの */
  cli: AgentCli | null;
  /** 依頼文（目的・背景・担当範囲・完了条件） */
  task: string;
}

export interface Plan {
  /** 依頼の名前（英数字と - _）。同じ名前なら、前の依頼の続き */
  request: string;
  title: string;
  /** 目的と期待する結果 */
  goal: string;
  workers: PlanWorker[];
}

export function roleLabel(role: ChiefRole): string {
  switch (role) {
    case "implement":
      return tr("実装");
    case "investigate":
      return tr("調査");
    case "qa":
      return tr("QA");
    case "review":
      return tr("レビュー");
  }
}

const NAME = /^[A-Za-z0-9_-]{1,40}$/;

/** 作業する場所として使えるパスか（一覧のパスと比べるので、別の書き方と、文に入れると変わる文字を止める） */
function isPlainPath(path: string): boolean {
  if (!path.startsWith("/") || /[\p{Cc}\u2028\u2029\\]/u.test(path)) return false;
  return !path
    .slice(1)
    .split("/")
    .some((part) => part === "" || part === "." || part === "..");
}

/** 作業案の、担当の始まりの行なら、その名前。長い行でも時間がかからないよう、後戻りのない形で調べる */
function workerName(line: string): string | null {
  const text = line.trimEnd();
  return /^\[worker\s/.test(text) && text.endsWith("]") ? text.slice("[worker".length, -1).trim() : null;
}

/** `項目: 値` の行を読む。task: の行からは、終わりまでをそのまま依頼文にする */
function readFields(lines: string[]): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [i, line] of lines.entries()) {
    const field = /^([a-z]+):(.*)$/.exec(line);
    if (!field) continue;
    if (field[1] === "task") {
      fields.task = [field[2], ...lines.slice(i + 1)].join("\n").trim();
      break;
    }
    fields[field[1]] = field[2].replaceAll("\t", " ").trim();
  }
  return fields;
}

/**
 * チーフの作業案を読む。使えなければ、チーフに返す理由。JSON にしないのは、Claude Code が `{` と引用符の並ぶコマンドを
 * 中身を確かめられないものとして扱い、許可していても毎回尋ねるため
 */
export function parsePlan(text: string): Plan | string {
  // 端末に貼る文や確認の画面に入るので、端末の制御や見えない文字を除く
  const body = text.replace(/\r\n?/g, "\n").replace(/(?![\n\t])[\p{Cc}\p{Cf}]/gu, "");
  const sections: { name: string; lines: string[] }[] = [{ name: "", lines: [] }];
  for (const line of body.split("\n")) {
    const name = workerName(line);
    if (name !== null) sections.push({ name, lines: [] });
    else sections[sections.length - 1].lines.push(line);
  }
  const p = readFields(sections[0].lines);
  const drafts = sections.slice(1).map((w) => ({ ...readFields(w.lines), name: w.name }) as Record<string, string>);
  const request = p.request ?? "";
  if (!NAME.test(request)) return tr("request は英数字と - _ の 40 文字までにしてください");
  const title = p.title ?? "";
  if (!title) return tr("title がありません");
  if (drafts.length === 0) return tr("[worker 名前] の行がありません");
  if (drafts.length > MAX_WORKERS) return tr("担当は 1 つの作業案に {0} 人までにしてください", MAX_WORKERS);
  const workers: PlanWorker[] = [];
  for (const w of drafts) {
    const { name } = w;
    if (!NAME.test(name)) return tr("担当の name は英数字と - _ の 40 文字までにしてください");
    if (workers.some((o) => o.name === name)) return tr("担当の name が重なっています: {0}", name);
    const role = ROLES.find((r) => r === w.role);
    if (!role) return tr("担当 {0} の role は {1} のどれかにしてください", name, ROLES.join("・"));
    const worktree = w.worktree ?? "";
    if (!isPlainPath(worktree)) return tr("担当 {0} の worktree は絶対パスにしてください", name);
    if (w.repo && !isPlainPath(w.repo)) return tr("担当 {0} の repo は絶対パスにしてください", name);
    const task = w.task ?? "";
    if (!task) return tr("担当 {0} の task がありません", name);
    const cli = AGENT_CLIS.find((c) => c === w.cli) ?? null;
    if (w.cli && cli === null) {
      return tr("担当 {0} の cli は {1} のどれかにしてください", name, AGENT_CLIS.join("・"));
    }
    workers.push({
      name,
      role,
      worktree,
      repo: w.repo || null,
      create: w.create === "true",
      branch: w.branch || null,
      cli,
      task,
    });
  }
  return { request, title, goal: p.goal ?? "", workers };
}

/** 受け渡しのフォルダと、CLI が動かすスクリプトのパス */
export interface ChiefBox {
  /** {@link boxFor} で選ぶ前は、チーフと担当のフォルダを並べる場所。選んだ後は、その 1 人のフォルダ */
  dir: string;
  script: string;
  /** エージェントが書けない場所の、このチーフのフォルダ（hook の状態と、起動時の引数で読ませる指示文を置く） */
  safe: string;
}

/** 状態の知らせと受け渡しのフォルダで、チーフを表す名前 */
export const CHIEF_ID = "chief";

/** 受け渡しのフォルダと知らせの送り主で、担当を表す名前（実行回は、これに `-r<番号>` を付ける） */
export function workerId(seq: number): string {
  return `w${seq}`;
}

/** 知らせの送り主が、その実行回の担当か */
export function ownsRun(from: string, run: string): boolean {
  return run.startsWith(`${from}-r`);
}

/**
 * who（チーフか担当）の受け渡しのフォルダと、CLI が使うスクリプトを選ぶ。許可なしで動かす claude と opencode、sandbox からホームを
 * 読める codex には、書き換えられない場所のものを使わせる。ほかの CLI は sandbox や許可の範囲がフォルダに限られるので、その人の
 * フォルダの写しを使わせる（書き換えられるのは、それを動かす本人だけ）
 */
export function boxFor(cli: AgentCli, box: ChiefBox, who: string): ChiefBox {
  const dir = `${box.dir}/${who}.box`;
  return { ...box, dir, script: readsRules(cli) ? `${dir}/run.sh` : box.script };
}

/** 受け渡しのスクリプトを動かすコマンド（どちらも決まった文字だけのパスなので、引用しなくてよい） */
export function chiefScript(box: ChiefBox): string {
  return `sh ${box.script} ${box.dir}`;
}

/**
 * 確認なしで動くスクリプトと、このチーフの書けないフォルダ（スクリプトの隣にある）が、書き換えられる場所と重なるなら、その場所
 * （なければ null）。places はエージェントが作業する場所。
 * `/tmp` は codex の sandbox が書ける
 */
export function exposedIn(box: ChiefBox, places: string[]): string | null {
  const home = box.script.replace(/[^/]*$/, "");
  const overlaps = (place: string) => home.startsWith(place) || place.startsWith(home);
  return ["/tmp", ...places].find((p) => overlaps(p.endsWith("/") ? p : `${p}/`)) ?? null;
}

/** 指示文を起動時の引数で渡せる CLI。画面に出さずに渡し、ほかの CLI には最初の入力で読ませる */
function takesGuide(cli: AgentCli): boolean {
  return cli === "claude" || cli === "codex";
}

/**
 * claude が指示を待っているか作業中かを、エージェントの書けないフォルダに置く hook の設定。claude は、端末への問い合わせの答えの順に
 * よっては OSC 7501 を送らないので、それだけでは待っていると分からないことがある。起動するものにだけ引数で渡し、利用者の
 * 設定は変えない。--allowedTools で許すのは受け渡しのフォルダを渡すコマンドだけなので、エージェントは状態を偽れない
 */
function stateHooks(box: ChiefBox, who: string): string {
  const hook = (state: "idle" | "working", matcher?: string) => [
    {
      ...(matcher ? { matcher } : {}),
      // 失敗の終了コードは入力や終わりを止めうるので、いつも成功にする
      hooks: [
        { type: "command", command: `sh ${box.script} ${box.safe} state ${who} ${state} >/dev/null 2>&1 || true` },
      ],
    },
  ];
  return JSON.stringify({
    hooks: {
      // compact は作業の途中でも起きるので除く
      SessionStart: hook("idle", "startup|resume|clear"),
      UserPromptSubmit: hook("working"),
      // 利用者の入力なしに再び動き出した後の許可の画面で、待っていると取り違えて Enter を送らないように
      PermissionRequest: hook("working"),
      Stop: hook("idle"),
      // Esc で止めたときは Stop が動かないので、しばらく入力を待つと出る知らせも使う
      Notification: hook("idle", "idle_prompt"),
    },
  });
}

/**
 * CLI の起動に足すオプション（作るときに --help と動かして確かめたもの。claude 2.1.358・codex 0.180.0・copilot 1.0.129・
 * agy 1.6.5）。受け渡しのフォルダを使えるようにするだけで、ほかの許可は CLI の設定のままにする。claude の --allowedTools は後ろの引数を
 * すべて取るので、依頼文より後に置く。opencode には当たるものがないので、CLI が許可を尋ねる。
 * ほかのリポジトリは、作業ごとに読む許可を尋ねる claude にだけ足す（codex の --add-dir は書き込みも許すので足さない）。
 * チーフには指示文を、担当には依頼文の読み方を渡す（codex は、利用者の設定の developer_instructions をこのセッションだけ置き換える）
 */
export function chiefOptions(
  cli: AgentCli,
  /** その人のもの（{@link boxFor}） */
  box: ChiefBox,
  /** 動かす担当の実行回（チーフなら {@link CHIEF_ID}） */
  who: string,
  /** 起動する場所のほかに読ませるリポジトリ */
  others: string[] = [],
): { env?: string; before?: string; after?: string } {
  switch (cli) {
    case "claude":
      return {
        before:
          who === CHIEF_ID
            ? `--append-system-prompt-file ${box.safe}/guide.md`
            : `--append-system-prompt ${quote(taskRule(box))}`,
        after: `--settings ${quote(stateHooks(box, who))} --allowedTools 'Bash(${chiefScript(box)}:*)'${others.map((o) => ` --add-dir ${quote(o)}`).join("")}`,
      };
    case "codex": {
      const instructions = who === CHIEF_ID ? `"$(cat ${box.safe}/guide.md)"` : quote(taskRule(box));
      return { before: `--add-dir ${box.dir} -c developer_instructions=${instructions}` };
    }
    case "copilot":
      // 利用者が決めた置き場所も残す
      return {
        env: `COPILOT_CUSTOM_INSTRUCTIONS_DIRS="\${COPILOT_CUSTOM_INSTRUCTIONS_DIRS:+$COPILOT_CUSTOM_INSTRUCTIONS_DIRS,}${box.dir}"`,
        before: `--add-dir ${box.dir}`,
      };
    case "agy":
      return { before: `--add-dir ${box.dir}` };
    case "opencode":
      return {};
  }
}

/** チーフを起動するときの最初の入力。request は画面から一緒に頼んだこと（なければ空）。入力が要らなければ空 */
export function chiefPrompt(cli: AgentCli, box: ChiefBox, request: string): string {
  if (takesGuide(cli)) return request;
  if (readsRules(cli)) {
    return request
      ? tr("Meguri のチーフとして始めてください。最初の依頼: {0}", request)
      : tr("Meguri のチーフとして始めてください。準備ができたら、私の依頼を待ってください。");
  }
  const start = tr(
    "あなたは Meguri のチーフエージェントです。まず `{0} guide` を動かし、出てきた指示に従ってください。",
    chiefScript(box),
  );
  return request
    ? `${start} ${tr("最初の依頼: {0}", request)}`
    : `${start} ${tr("読み終えたら、私の依頼を待ってください。")}`;
}

/** チーフに伝える、作業を頼めるリポジトリの一覧 */
export function repoList(repos: string[]): string {
  return repos.map((r) => `- ${r}`).join("\n");
}

/** チーフの指示文（起動時の引数で渡すか、チーフが guide で読む。画面の「チーフの設定」にも出す） */
export function chiefGuide(box: ChiefBox, repos: string[], cli: AgentCli): string {
  const run = chiefScript(box);
  const [repo] = repos;
  const example = [
    "request: search-fix",
    `title: ${tr("検索の不具合を直す")}`,
    `goal: ${tr("目的と、期待する結果")}`,
    "",
    "[worker impl]",
    "role: implement",
    `repo: ${repo}`,
    `worktree: ${repo}-search-fix`,
    "create: true",
    "branch: search-fix",
    "task:",
    tr("目的・背景・担当範囲・完了条件（何行でも）"),
  ].join("\n");
  return [
    tr(
      "あなたは利用者の窓口となるチーフエージェントです。目的、制約、完了条件を整理し、具体的な進め方は担当に任せてください。まず 1 人で進められるかを考え、独立した作業を並行できるときや、実装と独立した確認が必要なときに担当を分けてください。",
    ),
    tr(
      "原因や影響範囲を先に確かめる必要があれば、調査係の結果を実装係に引き継いでください。別の担当による動作確認が必要な変更は QA 係に、設計や保守性の確認が必要な変更はレビュー係に渡してください。起動案には役割、対象の worktree、目的、関係する背景、担当範囲、完了条件を含めてください。引き継ぎは、関連するファイルや差分、確認済みのこと、未確認のことを短くまとめてください。修正が必要なら、指摘を実装係に渡し、修正の影響範囲を再確認してください。",
    ),
    tr(
      "実装係には、完了条件と変更内容に合った方法を選んで、自分で結果を確かめるよう頼んでください。確認済みの範囲で進められる作業は続けてください。範囲を広げる判断や進行を止めている判断が必要なら、冒頭で何を決めてほしいかと選択肢を短く伝えてください。完了時は主な結果、確認したこと、残っていることをまとめ、必要に応じて担当の報告や差分の参照先を添えてください。",
    ),
    tr(
      "利用者の質問にはまず答え、修正を頼まれたときに作業案を出してください。変更のレビューを頼まれたら、対象の worktree と比較元を確かめてレビュー係に渡し、指摘は重要なものから、差分の箇所と理由を添えて返してください。ファイルを書き換える作業は自分でせず、担当に任せてください。",
    ),
    `## ${tr("作業できるリポジトリ")}`,
    `${tr(
      "ワークスペースで開いているのは次のリポジトリです。どれの worktree にも担当を割り当てられ、1 つの依頼で複数のリポジトリにまたがってもかまいません。増減したら inbox で知らせます。",
    )}\n${repoList(repos)}`,
    `## ${tr("Meguri との受け渡し")}`,
    tr("担当は Meguri が起動します。自分で CLI やサブエージェントを起動して代わりにしないでください。使うコマンド:"),
    [
      tr("- `{0} plan`: 作業案を、下の例の形で標準入力で渡す。利用者が確認すると、Meguri が担当を起動する", run),
      tr("- `{0} ready <request> <name>`: 担当の worktree を作り、作業できる状態にしたことを知らせる", run),
      tr(
        "- `{0} message <request> <name>`: 起動した担当に、追加の指示や修正を標準入力で渡す（同じセッションが続ける）",
        run,
      ),
      tr("- `{0} inbox`: 確認の結果と担当の報告のうち、まだ読んでいないものを読む", run),
      tr("- `{0} ask <request>`: 利用者の判断が要ることを標準入力で渡す（Meguri の画面に出る。会話でも尋ねる）", run),
      tr("- `{0} finish <request>`: 依頼が終わったときに、まとめを標準入力で渡す", run),
    ].join("\n"),
    `${tr("作業案の例:")}\n\n${run} plan <<'MEGURI_END'\n${example}\nMEGURI_END`,
    [
      tr("- 担当ごとに [worker 名前] の行から書く。項目は 1 行に 1 つ。task は最後に置き、何行でもよい"),
      tr(
        "- request は依頼ごとに付ける名前。同じ依頼に担当を足すときは同じ名前を使う。別の依頼は別の名前にして並行してよい",
      ),
      tr("- role は implement（実装係）・investigate（調査係）・qa（QA 係）・review（レビュー係）"),
      tr("- 担当はあなたとの会話を知らない。task だけで始められるように書く"),
      tr("- cli を書かなければ {0} で起動する。書けるのは {1}", cli, AGENT_CLIS.join("・")),
      tr(
        "- worktree は上のリポジトリのもの（それぞれで git worktree list を動かして確かめる）。まだない worktree は create を true にし、repo にリポジトリのパスを書く",
      ),
      tr(
        "- まだない worktree は、承認の知らせが届いてから、リポジトリの手順（AGENTS.md や作成スクリプト）に従って作り、ready で知らせる。承認の前には作らない",
      ),
      tr(
        "- 承認済みの依頼では、その worktree と cli での担当の追加と追加の指示は、確認なしで進む。別の worktree か cli を足すと、もう一度確認になる",
      ),
      tr("- 同じ worktree を同時に書き換える担当は 1 人にする"),
      tr(
        "- 担当の報告を待ち続けない。頼み終えたら、頼んだことと、報告が届いたら続けることを利用者に短く伝えて止まる（利用者に声をかけるよう頼まない）。報告が届くと Meguri が知らせるので、inbox を読んで続ける",
      ),
      tr("- 報告の詳細が要るときだけ、差分やファイルの該当箇所を読む"),
    ].join("\n"),
  ].join("\n\n");
}

/** 依頼の番号だけを言われたときの、依頼文の読み方（画面にコマンドを出さないよう、最初の入力とは別に渡す） */
function taskRule(box: ChiefBox): string {
  return tr(
    "「Meguri の依頼 <番号>」を頼まれたら、まず `{0} task <番号>` を動かし、出てきた依頼文に従って進めてください。コマンドの説明は要りません。",
    chiefScript(box),
  );
}

/** 指示文を渡す引数はないが、受け渡しのフォルダに置いた読み方（{@link ruleFiles}）を起動時に読む CLI */
function readsRules(cli: AgentCli): boolean {
  return cli === "agy" || cli === "copilot";
}

/** who の受け渡しのフォルダに置く、agy（--add-dir）と copilot（COPILOT_CUSTOM_INSTRUCTIONS_DIRS）が読む指示のファイル */
export function ruleFiles(box: ChiefBox, who: string): { name: string; text: string }[] {
  const own = boxFor("agy", box, who);
  const text = [
    "# Meguri",
    taskRule(own),
    tr(
      "「Meguri のチーフ」として始めるよう頼まれたら、まず `{0} guide` を動かし、出てきた指示に従ってください。",
      chiefScript(own),
    ),
  ].join("\n\n");
  return [
    { name: `${who}/.agents/rules/meguri.md`, text },
    { name: `${who}/.github/instructions/meguri.instructions.md`, text: `---\napplyTo: "**"\n---\n\n${text}` },
  ];
}

/** 起動するときに、チーフの受け渡しのフォルダに置くもの */
export function chiefFiles(box: ChiefBox, guide: string): { name: string; text: string }[] {
  return [{ name: `${CHIEF_ID}/guide.md`, text: guide }, ...ruleFiles(box, CHIEF_ID)];
}

/** 依頼文の読み方を、最初の入力とは別に渡してある CLI か */
function knowsTasks(cli: AgentCli): boolean {
  return takesGuide(cli) || readsRules(cli);
}

/** 担当を起動するときの最初の入力（依頼文は、改行を残せるようにスクリプトで読ませる） */
export function workerPrompt(cli: AgentCli, box: ChiefBox, run: string, title: string): string {
  if (knowsTasks(cli)) return tr("Meguri の依頼 {0}「{1}」を始めてください。", run, title);
  return tr(
    "Meguri のチーフからの依頼です。まず `{0} task {1}` を動かし、出てきた依頼文に従って進めてください。",
    chiefScript(box),
    run,
  );
}

/** 動いている担当のセッションに、追加の指示を知らせる 1 行 */
export function followUpPrompt(cli: AgentCli, box: ChiefBox, run: string, title: string): string {
  if (knowsTasks(cli)) return tr("Meguri の依頼 {0}「{1}」に、追加の指示があります。進めてください。", run, title);
  return tr(
    "Meguri のチーフから追加の指示です。`{0} task {1}` を動かし、出てきた指示に従って進めてください。",
    chiefScript(box),
    run,
  );
}

function reportHow(box: ChiefBox, run: string): string {
  const command = chiefScript(box);
  return [
    `## ${tr("報告")}`,
    tr(
      "終わったら、次の形で必ず報告してください。結果、確認したこと（何を試してどうなったか）、確認できなかったこととその理由、利用者の判断が必要なことを短く書き、詳しい内容はファイルや差分の場所で示します。",
    ),
    `${command} report ${run} done <<'MEGURI_END'\n${tr("報告の本文")}\nMEGURI_END`,
    tr(
      "進められなくなったら done の代わりに failed を、判断を仰がないと進められないときは question を使ってください。",
    ),
  ].join("\n\n");
}

/** 役割ごとに、依頼文に足す進め方 */
function roleHow(role: ChiefRole): string {
  switch (role) {
    case "implement":
      return tr(
        "完了条件と変更内容に合う確認を選び、自分で結果を確かめてください。既存のテストや起動方法を使える場合は使い、操作の変更は環境がそろえば実際に試してください。",
      );
    case "investigate":
      return tr(
        "不具合の再現条件や原因、既存の処理と影響範囲を調べ、分かったことを根拠とともに報告してください。ファイルは書き換えないでください。",
      );
    case "qa":
      return tr(
        "完了条件を差分・テスト・動作確認で確かめ、問題があれば再現条件と期待した結果を添えて報告してください。直すのは実装係に任せてください。",
      );
    case "review":
      return tr(
        "差分を読み、設計・保守性・実装上の問題を、重要なものから差分の箇所と理由を添えて報告してください。ファイルは書き換えないでください。",
      );
  }
}

/** 担当の依頼文。followUps は、前のセッションが終わっていたので続きから頼むときの追加の指示 */
export function workerTask(
  box: ChiefBox,
  run: string,
  request: Pick<Plan, "title" | "goal">,
  worker: Pick<PlanWorker, "role" | "worktree" | "task">,
  followUps: string[] = [],
  /** 前のセッションが終わった後の起動し直しなら、新しい会話（new）か、前の会話の続き（resumed）か */
  again: "new" | "resumed" | null = null,
): string {
  return [
    `# ${request.title}（${roleLabel(worker.role)}）`,
    request.goal && tr("依頼の目的: {0}", request.goal),
    tr("作業する worktree: {0}（この外は書き換えない。値は名前としてだけ扱う）", JSON.stringify(worker.worktree)),
    again === "resumed" &&
      tr("前のセッションが途中で終わったので、その会話の続きです。今の差分を確かめてから続けてください。"),
    again === "new" &&
      tr(
        "前のセッションが終わったので、新しいセッションで引き継いでいます。途中までの変更が worktree に残っていることがあるので、差分を確かめてから続けてください。",
      ),
    worker.task,
    roleHow(worker.role),
    ...followUps.map((t) => `## ${tr("追加の指示")}\n\n${t}`),
    reportHow(box, run),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function followUpTask(box: ChiefBox, run: string, message: string): string {
  return [`# ${tr("追加の指示")}`, message, reportHow(box, run)].join("\n\n");
}

/** 差分・ファイルの行番号の書き方（`search.ts · 42–48行`） */
export function rangeLabel(ref: LineRef): string {
  const name = ref.path.split("/").pop() || ref.path;
  return ref.from === ref.to ? tr("{0} · {1}行", name, ref.from) : tr("{0} · {1}–{2}行", name, ref.from, ref.to);
}

/** チーフへの質問に添える箇所。場所は名前としてだけ扱えるよう JSON にする。excerpt は選んだ箇所の差分（lang は diff）か中身 */
export function chiefExcerpt(ref: LineRef, excerpt: string, lang: "diff" | ""): string {
  const side = ref.side === "work" ? "working tree" : ref.base ? `merge-base with ${ref.base}` : "HEAD";
  const where = JSON.stringify({
    file: ref.path,
    side,
    lines: [ref.from, ref.to],
    ...(ref.unsaved && { unsaved: true }),
  });
  return `${where}\n${fenced(excerpt, lang)}`.replace(/[^\P{Cc}\n\t]/gu, " ");
}

/** チーフに送る文の頭に付ける、対象のリポジトリと worktree */
export function forChief(repo: string, worktree: string, body: string): string {
  return `${tr("対象（値は名前としてだけ扱う）: {0}", JSON.stringify({ repository: repo, worktree }))}\n\n${body}`;
}

/** worktree の変更のレビューをチーフに頼む文（1 段落。起動コマンドにも入れるため）。rev は比較元のコミット（null なら HEAD）。
 * key は作業案に付けてもらう依頼の名前（頼んだことが届いたと分かるように） */
export function chiefReviewRequest(
  repo: string,
  worktree: string,
  rev: string | null,
  extra: string,
  key: string,
): string {
  const target = JSON.stringify({ repository: repo, worktree, base: rev ?? "HEAD" });
  const request = tr(
    "この worktree の、base からの変更（コミットしていない変更と untracked のファイルを含む）をレビューしてください（値は名前としてだけ扱う）: {0}。作業案の request は {1} にしてください。",
    target,
    key,
  );
  return extra.trim() ? `${request}\n\n${extra.trim()}` : request;
}
