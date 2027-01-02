import { describe, expect, it, vi } from "vitest";
import { agentCliOf, agentCommand } from "$lib/domain/agent";
import {
  boxFor,
  exposedIn,
  CHIEF_ID,
  chiefExcerpt,
  chiefGuide,
  chiefOptions,
  chiefPrompt,
  ruleFiles,
  followUpPrompt,
  workerPrompt,
  parsePlan,
  workerTask,
} from "$lib/domain/chief";

vi.mock("$lib/i18n/i18n.svelte", () => ({
  tr: (s: string, ...v: unknown[]) => s.replace(/\{(\d+)\}/g, (_, i) => String(v[Number(i)])),
}));

const head = "request: fix\ntitle: 直す\n";
const worker = (over: Record<string, string> = {}, name = "impl") => {
  const fields = { role: "implement", worktree: "/r-x", create: "true", branch: "x", task: "直す", ...over };
  return `\n[worker ${name}]\n${Object.entries(fields)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n")}\n`;
};

const box = { dir: "/d", script: "/s.sh", safe: "/safe" };

describe("作業案を読む", () => {
  it("担当ごとに項目を読み、依頼文は次の担当までの全部にする", () => {
    const body = `${head}goal: 期待: 0 件\n${worker({ task: '\n目的: {"a": 1}\n\nrole: ではない' })}${worker({ role: "qa", create: "", cli: "codex" }, "qa")}`;
    expect(parsePlan(body)).toEqual({
      request: "fix",
      title: "直す",
      goal: "期待: 0 件",
      workers: [
        {
          name: "impl",
          role: "implement",
          worktree: "/r-x",
          repo: null,
          create: true,
          branch: "x",
          cli: null,
          task: '目的: {"a": 1}\n\nrole: ではない',
        },
        // task より後の cli は依頼文の一部になる
        {
          name: "qa",
          role: "qa",
          worktree: "/r-x",
          repo: null,
          create: false,
          branch: "x",
          cli: null,
          task: "直す\ncli: codex",
        },
      ],
    });
  });

  it("指示文に載せる例は、そのまま読める", () => {
    const guide = chiefGuide(box, ["/r/app", "/r/web"], "claude");
    const example = /plan <<'MEGURI_END'\n([\s\S]*?)\nMEGURI_END/.exec(guide)![1];
    expect(parsePlan(example)).toMatchObject({
      request: "search-fix",
      workers: [{ name: "impl", repo: "/r/app", create: true }],
    });
    expect(guide).toContain("- /r/app\n- /r/web");
  });

  it.each([
    ["形が違う", "{}"],
    ["名前が使えない", `request: ../x\ntitle: a\n${worker()}`],
    ["担当がいない", head],
    ["担当が多すぎる", head + Array.from({ length: 9 }, (_, i) => worker({}, `w${i}`)).join("")],
    ["名前が重なる", head + worker() + worker()],
    ["役割がない", head + worker({ role: "boss" })],
    ["相対パス", head + worker({ worktree: "x" })],
    ["上に戻るパス", head + worker({ worktree: "/r/../etc" })],
    ["CLI がない", `${head}\n[worker a]\nrole: qa\nworktree: /r\ncli: rm -rf\ntask: x`],
    ["依頼文がない", head + worker({ task: " " })],
  ])("%s なら理由を返す", (_name, body) => {
    expect(typeof parsePlan(body)).toBe("string");
  });
});

describe("起動コマンド", () => {
  it.each(["claude", "codex", "copilot", "opencode", "agy"] as const)("%s を、オプションを付けても見分ける", (cli) => {
    for (const request of ["", "レビューして"]) {
      const command = `${agentCommand(cli, chiefPrompt(cli, box, request), chiefOptions(cli, box, CHIEF_ID))}; exit`;
      expect(agentCliOf(command)).toBe(cli);
    }
  });

  it("claude には、受け渡しのスクリプトをこのフォルダでだけ許す", () => {
    const command = agentCommand("claude", "x", chiefOptions("claude", box, "w1-r1"));
    expect(command).toContain(`"$MEGURI_PROMPT" --settings '`);
    expect(command).toContain(`' --allowedTools 'Bash(sh /s.sh /d:*)'`);
  });

  it("担当の最初の入力にコマンドを出さず、読み方は別に渡す", () => {
    for (const cli of ["claude", "codex", "copilot", "agy"] as const) {
      expect(workerPrompt(cli, box, "w1-r1", "直す")).toBe("Meguri の依頼 w1-r1「直す」を始めてください。");
      expect(followUpPrompt(cli, box, "w1-r2", "直す")).not.toContain("sh ");
    }
    expect(chiefOptions("claude", box, "w1-r1").before).toContain("sh /s.sh /d task");
    expect(chiefOptions("codex", box, "w1-r1").before).toContain("sh /s.sh /d task");
    for (const { text } of ruleFiles(box, "w1")) expect(text).toContain("sh /d/w1.box/run.sh /d/w1.box task");
    expect(workerPrompt("opencode", box, "w1-r1", "直す")).toContain("sh /s.sh /d task w1-r1");
  });

  it("claude には、状態を知らせる hook を、失敗しても入力を止めない形で渡す", () => {
    const settings = /--settings '([^']*)'/.exec(chiefOptions("claude", box, "w1-r1").after!)![1];
    const { hooks } = JSON.parse(settings) as Record<string, Record<string, { hooks: { command: string }[] }[]>>;
    expect(hooks.Stop[0].hooks[0].command).toBe("sh /s.sh /safe state w1-r1 idle >/dev/null 2>&1 || true");
    expect(hooks.UserPromptSubmit[0].hooks[0].command).toContain("state w1-r1 working");
  });

  it("許可なしで動かす CLI には、エージェントの書けない場所のスクリプトを使わせる", () => {
    for (const cli of ["claude", "codex", "opencode"] as const) {
      expect(boxFor(cli, box, "w1")).toEqual({ ...box, dir: "/d/w1.box" });
    }
    expect(boxFor("agy", box, "chief")).toEqual({ dir: "/d/chief.box", script: "/d/chief.box/run.sh", safe: "/safe" });
  });

  it("スクリプトや、このチーフの書けないフォルダと重なる場所を見つける", () => {
    const home = { dir: "/tmp/m/x", script: "/h/share/chief.sh", safe: "/h/share/chiefs/x" };
    expect(exposedIn(home, ["/r", "/h/share2"])).toBeNull();
    for (const place of ["/h", "/", "/h/share", "/h/share/chiefs/x"]) expect(exposedIn(home, [place])).toBe(place);
    expect(exposedIn({ ...home, script: "/tmp/h/chief.sh" }, [])).toBe("/tmp");
  });

  it("指示文を引数で渡せる CLI では、最初の入力に出さない", () => {
    expect(chiefPrompt("claude", box, "")).toBe("");
    expect(chiefPrompt("codex", box, "レビューして")).toBe("レビューして");
    expect(chiefPrompt("agy", box, "")).not.toContain("sh ");
    for (const { text } of ruleFiles(box, "w1")) expect(text).toContain("sh /d/w1.box/run.sh /d/w1.box guide");
    expect(chiefPrompt("opencode", box, "")).toContain("sh /s.sh /d guide");
    const command = agentCommand("claude", "", chiefOptions("claude", box, CHIEF_ID));
    expect(command).toContain("; claude --append-system-prompt-file /safe/guide.md --settings ");
    // 担当には、チーフの指示文を渡さない
    expect(chiefOptions("codex", box, "w1-r1").before).not.toContain("guide.md");
  });
});

describe("渡す文", () => {
  it("担当の依頼文に、場所・依頼・追加の指示・報告のしかたを入れる", () => {
    const text = workerTask(box, "w1-r2", { title: "T", goal: "G" }, { role: "qa", worktree: "/r", task: "見る" }, [
      "もう一度",
    ]);
    for (const part of ["G", "/r", "見る", "もう一度", "sh /s.sh /d report w1-r2 done"]) expect(text).toContain(part);
  });

  it("差分の中に ``` があっても囲みを閉じず、制御文字を除く", () => {
    const text = chiefExcerpt({ path: "a.md", side: "work", from: 1, to: 2, text: "" }, "+```\n+\x1b[31m", "diff");
    expect(text).toContain("\n````diff\n+```\n+ [31m\n````");
  });

  it("作業案の端末の制御や見えない文字を除き、長い行でも時間をかけない", () => {
    const plan = (title: string) => `request: a\ntitle: ${title}\n[worker w]\nrole: qa\nworktree: /r\ntask: 見る`;
    expect(parsePlan(plan("直す\x1b[201~\u202eる"))).toMatchObject({ title: "直す[201~る" });
    const started = performance.now();
    parsePlan(`[worker ${" ".repeat(190_000)}\n${plan("x")}`);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
