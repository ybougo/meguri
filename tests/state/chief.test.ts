import { closeTerminal, closeTerminals, confirmQuit } from "$lib/state/closing";
import { answerConfirm, confirmRequest } from "$lib/state/confirm.svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChiefFile, ChiefPoll } from "$lib/ipc/chief";
import type { RepoStatus } from "$lib/ipc/git";
import { agentTargets, sendToAgent } from "$lib/state/agentRequests";
import { chiefExamples } from "$lib/state/chiefExamples";
import { tokenCount, workerNeed } from "$lib/state/chiefLabels";
import { attentionCount, Repos, type Repo, type WorkspaceBackend } from "$lib/state/repos.svelte";

vi.mock("$lib/i18n/i18n.svelte", () => ({
  tr: (s: string, ...v: unknown[]) => s.replace(/\{(\d+)\}/g, (_, i) => String(v[Number(i)])),
  getLanguage: () => "ja",
}));

const worktree = (path: string, over: object = {}) => ({
  path,
  is_main: path === "/r",
  detached: false,
  bare: false,
  prunable: false,
  locked: false,
  branch: "main",
  head: null,
  commit: null,
  upstream: null,
  dirty: 0,
  filters_off: false,
  ...over,
});

/** 知らせを 1 件ずつ届けられるバックエンド */
class Fake {
  paths = ["/r"];
  /** ほかのリポジトリの worktree（メインの worktree のパスごと） */
  others: Record<string, string[]> = {};
  /** worktree を実際に持っているリポジトリ（メインのもの） */
  owners: Record<string, string> = {};
  /** フォルダを含む worktree のルート（自身でなければ） */
  tops: Record<string, string> = {};
  written: ChiefFile[] = [];
  private seq = 0;
  wake: ((poll: ChiefPoll) => void) | null = null;
  readonly chief = {
    open: vi.fn<WorkspaceBackend["chief"]["open"]>(async () => ({
      dir: "/tmp/meguri-chief/x",
      script: "/h/chief.sh",
      safe: "/h/safe",
    })),
    poll: vi.fn(() => new Promise<ChiefPoll>((resolve) => (this.wake = resolve))),
    write: vi.fn(async (_d: string | null, _id: string, files: ChiefFile[]) => void this.written.push(...files)),
    load: vi.fn(async () => ""),
    usage: vi.fn<WorkspaceBackend["chief"]["usage"]>(async () => []),
    close: vi.fn(async () => {}),
  };
  readonly backend = {
    chief: this.chief,
    repoStatus: vi.fn(async (_distro: string | null, path: string): Promise<RepoStatus> => ({
      kind: "repo",
      common_dir: `${this.owners[path] ?? (path in this.others ? path : "/r")}/.git`,
      distro: "",
      toplevel: this.tops[path] ?? path,
      worktrees: (this.others[path] ?? this.paths).map((p) => worktree(p, { is_main: p === "/r" || p in this.others })),
      branches: [],
      remote_branches: [],
      default_branch: null,
      stashes: [],
    })),
    alertUnseen: vi.fn(),
    repoFetch: vi.fn(async () => true),
    repoPullRequests: vi.fn(async () => null),
  } as unknown as WorkspaceBackend;

  /** CLI からの知らせを届け、扱い終えるのを待つ */
  async send(kind: string, a = "", b = "", body = "", name = String(++this.seq), from = senderOf(kind, a)) {
    await vi.waitFor(() => expect(this.wake).not.toBeNull());
    const wake = this.wake!;
    this.wake = null;
    const states = kind === "state" ? [{ name, who: a, state: b, session: body }] : [];
    wake({ unread: 0, messages: kind === "state" ? [] : [{ name, from, kind, a, b, body }], states });
    await vi.waitFor(() => expect(this.wake).not.toBeNull());
  }

  inbox(): string {
    return this.written
      .filter((f) => f.name.startsWith("chief/inbox/"))
      .map((f) => f.text)
      .join("\n");
  }
}

/** 知らせを置くのが自然な送り主（担当の報告と会話なら、その担当） */
function senderOf(kind: string, a: string): string {
  return (kind === "report" || kind === "session") && a !== "chief" ? a.split("-r")[0] : "chief";
}

function planOf(workers: object[], request = "fix"): string {
  const sections = workers.map((w) => {
    const { name, task, ...rest } = w as Record<string, unknown>;
    const fields = Object.entries({ ...rest, task }).map(([k, v]) => `${k}: ${String(v)}`);
    return `[worker ${String(name)}]\n${fields.join("\n")}`;
  });
  return [`request: ${request}`, "title: 直す", ...sections].join("\n");
}
const impl = { name: "impl", role: "implement", worktree: "/r", task: "直す" };

describe("チーフ", () => {
  let fake: Fake;
  let repos: Repos;
  let repo: Repo;

  beforeEach(async () => {
    fake = new Fake();
    repos = new Repos(fake.backend);
    await repos.open({ distro: null, path: "/r" });
    repo = repos.list[0];
    await vi.waitFor(() => expect(repo.status?.kind).toBe("repo"));
    expect(await repos.startChief(repo.id, "claude")).toBe(true);
  });

  const chief = () => repos.chiefs.current!;
  const request = () => chief().requests[0];
  const terms = () => repo.groups.flatMap((g) => g.terms);
  const status = (id: number, state: "idle" | "working" | "blocked") => {
    const group = repo.groups.find((g) => g.terms.some((t) => t.id === id))!;
    repos.setStatus(repo.id, group.path, id, { state } as never);
  };

  /** 作業案を承認し、担当を起動する */
  async function startWorker() {
    await fake.send("plan", "", "", planOf([impl]));
    await repos.approvePlan("fix", request().plan!.id);
    return request().workers[0];
  }

  it("CLI が OSC 7501 で状態を知らせなくても、hook の知らせで待っていると分かれば続きを頼む", async () => {
    await startWorker();
    const term = repos.chiefTerm()!;
    await fake.send("state", "chief", "working");
    await fake.send("report", "w1-r1", "done", "直しました");
    chief().unread = 1;
    await fake.send("state", "chief", "working");
    expect(term.paste).toBeNull();
    expect(repos.heldNotice()).toBeNull();
    await vi.waitFor(() => expect(fake.wake).not.toBeNull());
    const wake = fake.wake!;
    fake.wake = null;
    wake({ unread: 1, messages: [], states: [{ name: "s", who: "chief", state: "idle", session: "" }] });
    await vi.waitFor(() => expect(term.paste?.text).toContain("inbox"));
  });

  it("続きを頼む知らせをもう読んでいれば、ほかの知らせが届いても頼まない", async () => {
    await startWorker();
    const term = repos.chiefTerm()!;
    status(term.id, "idle");
    const poll = async (unread: number) => {
      await vi.waitFor(() => expect(fake.wake).not.toBeNull());
      const wake = fake.wake!;
      fake.wake = null;
      wake({ unread, messages: [], states: [] });
      await vi.waitFor(() => expect(fake.wake).not.toBeNull());
    };
    // 承認の結果は読み終えた
    await poll(0);
    fake.others["/s"] = ["/s"];
    await repos.open({ distro: null, path: "/s" });
    await vi.waitFor(() => expect(repos.list[1].status?.kind).toBe("repo"));
    await poll(0);
    expect(fake.inbox()).toContain("リポジトリが変わりました");
    await poll(1);
    expect(term.paste).toBeNull();
    await fake.send("report", "w1-r1", "done", "直した");
    await poll(2);
    expect(term.paste?.text).toContain("inbox");
  });

  it("入力を待っている担当は理由を出し、依頼の全文を残してターミナルを隣に出す", async () => {
    const worker = await startWorker();
    expect(workerNeed(repos, worker)).toBeNull();
    status(worker.termId!, "blocked");
    expect(workerNeed(repos, worker)).toContain("答えを待っています");
    repos.openRequest(repo.id, "fix", "直す");
    const page = repos.focusedPane!;
    repos.answerWorker("fix", "impl");
    expect(page.docs.find((d) => d.id === page.activeDocId)?.kind).toBe("request");
    expect(repos.focusedPane!.id).not.toBe(page.id);
    expect(repos.focusedPane!.activeTermId).toBe(worker.termId);
    status(worker.termId!, "working");
    expect(workerNeed(repos, worker)).toBeNull();
  });

  it("打ちかけの文があって知らせを伝えられないときは、理由を出す", async () => {
    await startWorker();
    const term = repos.chiefTerm()!;
    status(term.id, "idle");
    repos.markDraft(repo.id, "/r", term.id, true);
    await fake.send("report", "w1-r1", "done", "直しました");
    chief().unread = 1;
    expect(repos.heldNotice()).toContain("入力欄に文がありそう");
    repos.markDraft(repo.id, "/r", term.id, false);
    expect(repos.heldNotice()).toBeNull();
  });

  it("担当への追加の指示も、hook の知らせで待っていると分かれば渡す", async () => {
    const worker = await startWorker();
    const term = repos.workerTerm(worker)!;
    await fake.send("message", "fix", "impl", "続き");
    expect(term.paste).toBeNull();
    await fake.send("state", "w1-r1", "idle");
    await vi.waitFor(() => expect(term.paste).not.toBeNull());
    await fake.send("state", "w1-r1", "working");
    expect(worker.handed).toEqual([]);
    // OSC 7501 で知らせてくるなら、そちらに従う
    status(term.id, "working");
    term.paste = null;
    await fake.send("message", "fix", "impl", "さらに");
    await fake.send("state", "w1-r1", "idle");
    expect(term.paste).toBeNull();
  });

  it("チーフはタブの左端に置いて表示し、起動し直しても左端に戻す", async () => {
    const order = () => terms().map((t) => t.id);
    const first = chief().termId!;
    expect(order().length).toBeGreaterThan(1);
    expect(order()[0]).toBe(first);
    expect(repos.focusedPane?.activeTermId).toBe(first);
    repos.closeTerminal(first);
    expect(await repos.startChief(repo.id, "claude")).toBe(true);
    expect(chief().termId).not.toBe(first);
    expect(order()[0]).toBe(chief().termId);
    expect(repos.focusedPane?.activeTermId).toBe(chief().termId);
  });

  it("続けて頼んでも、チーフは 1 つだけ起動する", async () => {
    const before = terms().length;
    await repos.startChief(repo.id, "claude");
    expect(terms()).toHaveLength(before);
    expect(fake.chief.open).toHaveBeenCalledTimes(1);
  });

  it("作業案は承認するまで担当を起動せず、承認したら裏のターミナルで起動する", async () => {
    const before = terms().length;
    const shown = repos.focusedPane!.activeTermId;
    await fake.send("plan", "", "", planOf([impl]));
    expect(terms()).toHaveLength(before);
    expect(attentionCount(chief())).toBe(1);

    await repos.approvePlan("fix", -1);
    expect(request().workers).toHaveLength(0);

    await repos.approvePlan("fix", request().plan!.id);
    const worker = request().workers[0];
    expect(worker.phase).toBe("running");
    expect(repos.workerTerm(worker)?.pane).toBeNull();
    expect(repos.focusedPane!.activeTermId).toBe(shown);
    expect(fake.written.some((f) => f.name === "w1/tasks/w1-r1" && f.text.includes("report w1-r1 done"))).toBe(true);
    expect(attentionCount(chief())).toBe(0);
  });

  it("承認済みの worktree の中の担当の追加はそのまま起動し、別の worktree が加わればもう一度確認する", async () => {
    await startWorker();
    await fake.send("plan", "", "", planOf([{ ...impl, name: "qa", role: "qa" }]));
    expect(request().workers.map((w) => w.name)).toEqual(["impl", "qa"]);

    fake.paths.push("/other");
    await fake.send("plan", "", "", planOf([{ ...impl, name: "more", worktree: "/other" }]));
    expect(request().workers).toHaveLength(2);
    expect(request().plan).not.toBeNull();
  });

  it("別の依頼の承認は使い回さない", async () => {
    await startWorker();
    await fake.send("plan", "", "", planOf([impl], "second"));
    expect(chief().requests[1].plan).not.toBeNull();
    expect(chief().requests[1].workers).toHaveLength(0);
  });

  it("一覧にない worktree は、新しく作ると書いていなければ断る", async () => {
    await fake.send("plan", "", "", planOf([{ ...impl, worktree: "/new" }]));
    expect(chief().requests).toHaveLength(0);
    expect(fake.inbox()).toContain("/new");
  });

  it("新しい worktree の担当は、一覧に出てから起動する", async () => {
    await fake.send("plan", "", "", planOf([{ ...impl, worktree: "/new", create: true }]));
    await repos.approvePlan("fix", request().plan!.id);
    const worker = request().workers[0];
    expect(worker.phase).toBe("preparing");
    await fake.send("ready", "fix", "impl");
    expect(worker.phase).toBe("preparing");
    fake.paths.push("/new");
    await fake.send("ready", "fix", "impl");
    expect(worker.phase).toBe("running");
  });

  it("報告で完了にし、見るまで印を残して、チーフにも渡す", async () => {
    const worker = await startWorker();
    await fake.send("report", "w1-r1", "done", "直しました");
    expect(worker.phase).toBe("done");
    expect(attentionCount(chief())).toBe(1);
    expect(fake.inbox()).toContain("直しました");
    repos.showWorker("fix", "impl");
    expect(attentionCount(chief())).toBe(0);
  });

  it("追加の指示は、担当が指示を待っていて打ちかけの文がないときだけ送る", async () => {
    const worker = await startWorker();
    const term = repos.workerTerm(worker)!;
    status(term.id, "blocked");
    await fake.send("message", "fix", "impl", "名前も直して");
    expect(term.paste).toBeNull();
    expect(worker.queued).toHaveLength(1);

    status(term.id, "working");
    repos.markDraft(repo.id, "/r", term.id);
    status(term.id, "idle");
    await Promise.resolve();
    expect(term.paste).toBeNull();

    status(term.id, "working");
    status(term.id, "idle");
    await vi.waitFor(() => expect(term.paste?.submit).toBeDefined());
    expect(term.paste!.text).toContain("w1-r2");
    expect(worker.queued).toHaveLength(0);
  });

  it("前の実行回から遅れて届いた報告は記録だけして、今の状態を変えない", async () => {
    const worker = await startWorker();
    const term = repos.workerTerm(worker)!;
    status(term.id, "idle");
    const sending = fake.send("message", "fix", "impl", "続き");
    await vi.waitFor(() => expect(term.paste?.submit).toBeDefined());
    term.paste!.submit!(true);
    await sending;
    expect(fake.inbox()).toContain("追加の指示を渡しました");
    expect(worker.runs).toHaveLength(2);
    await fake.send("report", "w1-r1", "failed", "古い");
    expect(worker.phase).toBe("running");
    expect(worker.runs[0].reports).toEqual([{ state: "failed", text: "古い", late: true }]);
  });

  it("貼った後に送れなかったら、貼ったままだとチーフに伝え、同じ指示を 2 度貼らない", async () => {
    const worker = await startWorker();
    const term = repos.workerTerm(worker)!;
    status(term.id, "idle");
    const sending = fake.send("message", "fix", "impl", "続き");
    await vi.waitFor(() => expect(term.paste?.submit).toBeDefined());
    term.paste!.submit!(false);
    await sending;
    expect(fake.inbox()).toContain("利用者が送るのを待っています");
    expect(worker.queued).toHaveLength(0);
  });

  it("作業案を出し直している間は、前の案を承認できない", async () => {
    await fake.send("plan", "", "", planOf([impl]));
    const old = request().plan!.id;
    let finish = () => {};
    vi.mocked(fake.backend.repoStatus).mockImplementationOnce(
      () => new Promise((_resolve, reject) => (finish = () => reject(new Error("no")))),
    );
    const sending = fake.send("plan", "", "", planOf([{ ...impl, task: "新しい案" }]));
    await vi.waitFor(() => expect(request().plan).toBeNull());
    await repos.approvePlan("fix", old);
    expect(request().workers).toHaveLength(0);
    finish();
    await sending;
    expect(request().plan!.workers[0].task).toBe("新しい案");
  });

  it("承認の知らせをチーフが読まないまま指示を待っていたら、続きを頼む", async () => {
    await fake.send("plan", "", "", planOf([impl]));
    const term = repos.chiefTerm()!;
    status(term.id, "working");
    await repos.approvePlan("fix", request().plan!.id);
    chief().unread = 1;
    expect(term.paste).toBeNull();
    status(term.id, "idle");
    expect(term.paste?.text).toContain("inbox");
    expect(chief().wakeAt).toBeNull();
  });

  it("承認の後にチーフの CLI が変わっても、確認に出した CLI で担当を起動する", async () => {
    await fake.send("plan", "", "", planOf([{ ...impl, worktree: "/new", create: true }]));
    await repos.approvePlan("fix", request().plan!.id);
    repos.markExited(repo.id, "/r", chief().termId!);
    expect(await repos.startChief(repo.id, "codex")).toBe(true);
    fake.paths.push("/new");
    await fake.send("ready", "fix", "impl");
    expect(repos.workerTerm(request().workers[0])!.command).toContain("claude ");
  });

  it("チーフへの知らせを書けなければ残し、次に試し直す", async () => {
    await startWorker();
    fake.chief.write.mockRejectedValueOnce(new Error("no"));
    await fake.send("report", "w1-r1", "done", "大事な報告");
    expect(fake.inbox()).toContain("大事な報告");
    expect(chief().notes).toHaveLength(0);
  });

  it("チーフが動いていなければ、判断待ちの質問を残す", async () => {
    await startWorker();
    await fake.send("ask", "fix", "", "どちらにしますか");
    repos.markExited(repo.id, "/r", chief().termId!);
    repos.answerQuestion("fix");
    expect(request().question).toBe("どちらにしますか");
  });

  it("追加の指示を書いている間に担当のセッションが終わったら、起動し直して渡す", async () => {
    const worker = await startWorker();
    const first = worker.termId!;
    status(first, "idle");
    fake.chief.write.mockImplementationOnce(async () => {
      repos.markExited(repo.id, "/r", first);
      return undefined;
    });
    await fake.send("message", "fix", "impl", "続き");
    expect(worker.termId).not.toBe(first);
    expect(worker.phase).toBe("running");
    expect(worker.queued).toHaveLength(0);
    expect(fake.written.some((f) => f.name.includes("/tasks/") && f.text.includes("続き"))).toBe(true);
  });

  it("利用者が担当を閉じたら、預かっている指示も書いている途中の指示も自動では渡さず、貼るよう頼まれたら起動し直す", async () => {
    const worker = await startWorker();
    status(worker.termId!, "working");
    await fake.send("message", "fix", "impl", "続き");
    repos.closeTerminal(worker.termId!);
    await fake.send("message", "fix", "impl", "さらに");
    expect(worker).toMatchObject({ phase: "failed", queued: ["続き", "さらに"] });
    expect(repos.workerTerm(worker)).toBeUndefined();
    // 閉じる前の報告が遅れて届いても、まだ渡していない指示は捨てない
    await fake.send("report", "w1-r1", "done", "直しました");
    expect(worker.queued).toEqual(["続き", "さらに"]);
    await repos.pasteQueued("fix", "impl");
    expect(worker).toMatchObject({ phase: "running", queued: [], stopped: false });

    status(worker.termId!, "working");
    status(worker.termId!, "idle");
    fake.chief.write.mockImplementationOnce(async () => {
      repos.closeTerminal(worker.termId!);
      return undefined;
    });
    await fake.send("message", "fix", "impl", "もう一度");
    expect(repos.workerTerm(worker)).toBeUndefined();
    expect(worker.queued).toEqual(["もう一度"]);
  });

  it("止めた後に届いた追加の指示でも、裏で起動し直さない", async () => {
    const worker = await startWorker();
    repos.closeTerminal(worker.termId!);
    await fake.send("message", "fix", "impl", "続き");
    expect(repos.workerTerm(worker)).toBeUndefined();
    expect(worker.queued).toEqual(["続き"]);
    expect(fake.inbox()).toContain("利用者が止めた");
  });

  it("作業中の知らせと追加の指示が一緒に届いたら、指示は送らずに預かる", async () => {
    const worker = await startWorker();
    await fake.send("state", "w1-r1", "idle");
    const wake = fake.wake!;
    fake.wake = null;
    const message = { name: "m", from: "chief", kind: "message", a: "fix", b: "impl", body: "続き" };
    wake({
      unread: 0,
      messages: [message],
      states: [{ name: "state.m", who: "w1-r1", state: "working", session: "" }],
    });
    await vi.waitFor(() => expect(fake.wake).not.toBeNull());
    expect(repos.workerTerm(worker)!.paste).toBeNull();
    expect(worker.queued).toEqual(["続き"]);
  });

  it("用意している間にリポジトリを閉じて開き直しても、止めた担当は起動しない", async () => {
    fake.others["/web"] = ["/web"];
    await repos.open({ distro: null, path: "/web" });
    await vi.waitFor(() => expect(repos.list[1].status?.kind).toBe("repo"));
    await fake.send("plan", "", "", planOf([impl]));
    fake.chief.write.mockImplementationOnce(async () => {
      repos.closeRepo(repo.id);
      await repos.open({ distro: null, path: "/r" });
    });
    await repos.approvePlan("fix", request().plan!.id);
    expect(request().workers[0]).toMatchObject({ phase: "failed", termId: null, stopped: true });
    // 利用者が動かせば起動する
    await vi.waitFor(() => expect(repos.list.at(-1)!.status?.kind).toBe("repo"));
    await repos.retryWorker("fix", "impl");
    expect(request().workers[0]).toMatchObject({ phase: "running", stopped: false });
  });

  it("担当を起動する順番を待つ間や用意している間に止めて起動し直しても、2 つ動かさない", async () => {
    fake.others["/web"] = ["/web"];
    await repos.open({ distro: null, path: "/web" });
    await vi.waitFor(() => expect(repos.list[1].status?.kind).toBe("repo"));
    await fake.send("plan", "", "", planOf([impl, { ...impl, name: "next" }]));
    let finish = () => {};
    fake.chief.write.mockImplementationOnce(() => new Promise<undefined>((r) => (finish = () => r(undefined))));
    const approving = repos.approvePlan("fix", request().plan!.id);
    repos.closeRepo(repo.id);
    await repos.open({ distro: null, path: "/r" });
    await vi.waitFor(() => expect(repos.list.at(-1)!.status?.kind).toBe("repo"));
    const [first, next] = request().workers;
    // 用意している間は起動し直せない
    expect(repos.canRetry(first)).toBe(false);
    await repos.retryWorker("fix", "next");
    expect(next.phase).toBe("running");
    finish();
    await approving;
    expect(next.runs).toHaveLength(1);
    expect(first).toMatchObject({ phase: "failed", runs: [] });
    expect(repos.canRetry(first)).toBe(true);
    await repos.retryWorker("fix", "impl");
    expect(first.runs).toHaveLength(1);
  });

  it("順番を待つ間に止めた担当の worktree は、チーフに作らせない", async () => {
    fake.others["/web"] = ["/web"];
    await repos.open({ distro: null, path: "/web" });
    await vi.waitFor(() => expect(repos.list[1].status?.kind).toBe("repo"));
    const fresh = { ...impl, name: "fresh", worktree: "/new", create: true, repo: "/r" };
    await fake.send("plan", "", "", planOf([fresh, impl]));
    fake.chief.write.mockImplementationOnce(async () => {
      repos.closeRepo(repo.id);
      return undefined;
    });
    await repos.approvePlan("fix", request().plan!.id);
    expect(request().workers[0]).toMatchObject({ phase: "failed", stopped: true });
    expect(fake.inbox()).not.toContain("/new を作り");
  });

  it("worktree の場所が普通のフォルダになっていたら、外側の worktree で起動しない", async () => {
    fake.paths = ["/r", "/r/wt"];
    await fake.send("plan", "", "", planOf([{ ...impl, worktree: "/r/wt" }]));
    fake.tops["/r/wt"] = "/r";
    await repos.approvePlan("fix", request().plan!.id);
    expect(request().workers[0]).toMatchObject({ phase: "failed", termId: null });
  });

  it("worktree を確かめられなければ、担当を起動しない", async () => {
    await fake.send("plan", "", "", planOf([impl]));
    vi.mocked(fake.backend.repoStatus).mockRejectedValueOnce(new Error("時間切れ"));
    await repos.approvePlan("fix", request().plan!.id);
    expect(request().workers[0]).toMatchObject({ phase: "failed", termId: null });
    expect(request().workers[0].problem).toContain("時間切れ");
  });

  it("答えを待ったまま終わった担当は、起動し直せるようにして worktree を空ける", async () => {
    const worker = await startWorker();
    await fake.send("report", "w1-r1", "question", "どちらにしますか");
    expect(repos.hasWorker("", "/r")).toBe(true);
    repos.markExited(repo.id, "/r", worker.termId!);
    expect(repos.canRetry(worker)).toBe(true);
    expect(repos.hasWorker("", "/r")).toBe(false);
    // 終わった後に質問が届いても同じ
    await fake.send("report", "w1-r1", "question", "どちらにしますか");
    expect(repos.canRetry(worker)).toBe(true);
  });

  it("Enter を押せなかった知らせは、入力欄が空いたらもう一度頼む", async () => {
    await startWorker();
    const term = repos.chiefTerm()!;
    await fake.send("report", "w1-r1", "done", "直しました");
    chief().unread = 1;
    status(term.id, "idle");
    const { submit } = term.paste!;
    term.paste = null;
    // 貼った後に作業が始まっても、文は入力欄に残っているので重ねて貼らない
    status(term.id, "working");
    repos.markDraft(repo.id, "/r", term.id);
    submit!(false);
    status(term.id, "idle");
    expect(term.paste).toBeNull();
    await vi.waitFor(() => expect(chief().wakeAt).not.toBeNull());
    expect(repos.heldNotice()).toContain("入力欄に文がありそう");
    term.draft = false;
    status(term.id, "idle");
    expect(term.paste).not.toBeNull();
  });

  it("完了の印を出していても、ほかに作業中のものがあれば送らない", async () => {
    await startWorker();
    const term = repos.chiefTerm()!;
    await fake.send("report", "w1-r1", "done", "直しました");
    chief().unread = 1;
    repos.setStatus(repo.id, "/r", term.id, { state: "done", kind: null, app: null, busy: true });
    expect(term.paste).toBeNull();
    repos.setStatus(repo.id, "/r", term.id, { state: "done", kind: null, app: null });
    expect(term.paste).not.toBeNull();
  });

  it("用意している間にチーフを終わらせたら起動せず、受け渡しのフォルダを片付ける", async () => {
    repos.endChief();
    fake.chief.close.mockClear();
    const count = terms().length;
    const starting = repos.startChief(repo.id, "claude");
    repos.endChief();
    expect(await starting).toBe(false);
    expect(repos.chiefs.current).toBeNull();
    expect(terms()).toHaveLength(count);
    expect(fake.chief.close).toHaveBeenCalledTimes(1);
  });

  it("エージェントの書ける場所にスクリプトがあれば、担当を割り当てない", async () => {
    chief().box.script = "/r/x/chief.sh";
    await fake.send("plan", "", "", planOf([impl]));
    expect(chief().requests).toHaveLength(0);
    expect(fake.inbox()).toContain("/r/x/chief.sh");
    // 起動するときは、書く前に確かめられるように作業する場所を渡す
    expect(fake.chief.open).toHaveBeenCalledWith(null, chief().id, ["/r"]);
  });

  it("渡した追加の指示は、担当が動き出す前に終わったら預かったものに戻し、起動は繰り返さない", async () => {
    const worker = await startWorker();
    repos.markExited(repo.id, "/r", worker.termId!);
    await fake.send("message", "fix", "impl", "もう一度");
    const second = worker.termId!;
    repos.markExited(repo.id, "/r", second);
    expect(worker.termId).toBe(second);
    repos.closeTerminal(second);
    expect(worker.termId).toBe(second);
    expect(worker.queued).toEqual(["もう一度"]);

    // 利用者が渡し直すまで届かないことを、チーフにも伝える
    await fake.send("message", "fix", "impl", "さらに");
    expect(fake.inbox()).toContain("渡し直すまで届きません");
    // 渡し直しても起動できなければ、保留のままにする
    fake.chief.write.mockRejectedValueOnce(new Error("no"));
    await repos.pasteQueued("fix", "impl");
    expect(worker.held).toBe(1);

    await repos.pasteQueued("fix", "impl");
    status(worker.termId!, "working");
    repos.markExited(repo.id, "/r", worker.termId!);
    expect(worker.queued).toHaveLength(0);
  });

  it("起動し直している間に前の報告と新しい指示が届いても、新しい指示を失わない", async () => {
    const worker = await startWorker();
    repos.markExited(repo.id, "/r", worker.termId!);
    await fake.send("message", "fix", "impl", "もう一度");
    repos.markExited(repo.id, "/r", worker.termId!);
    let finish = () => {};
    fake.chief.write.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve(undefined))));
    const pasting = repos.pasteQueued("fix", "impl");
    await fake.send("report", "w1-r2", "done", "できました");
    await fake.send("message", "fix", "impl", "新しい指示");
    finish();
    await pasting;
    // 済んだ指示では起動せず、新しい指示だけを渡す
    expect(worker.queued).toHaveLength(0);
    expect(worker.handed).toEqual(["新しい指示"]);
    expect(worker.runs).toHaveLength(3);
  });

  it("起動し直している間に前の報告が届いたら、起動できなくても済んだ指示を戻さない", async () => {
    const worker = await startWorker();
    repos.markExited(repo.id, "/r", worker.termId!);
    await fake.send("message", "fix", "impl", "もう一度");
    repos.markExited(repo.id, "/r", worker.termId!);
    let fail = () => {};
    fake.chief.write.mockImplementationOnce(() => new Promise((_, reject) => (fail = () => reject(new Error("no")))));
    const pasting = repos.pasteQueued("fix", "impl");
    await fake.send("report", "w1-r2", "done", "できました");
    fail();
    await pasting;
    expect(worker.queued).toHaveLength(0);
    expect(worker.held).toBe(0);
  });

  it("追加の指示を書いている間に担当が終わったら、先に渡した指示の保留を保ち、起動し直さない", async () => {
    const worker = await startWorker();
    const term = repos.workerTerm(worker)!;
    status(term.id, "blocked");
    await fake.send("message", "fix", "impl", "先の指示");
    await repos.pasteQueued("fix", "impl");
    await fake.send("message", "fix", "impl", "後の指示");
    let finish = () => {};
    fake.chief.write.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve(undefined))));
    const pasting = repos.pasteQueued("fix", "impl");
    repos.markExited(repo.id, "/r", term.id);
    finish();
    await pasting;
    expect(worker.termId).toBe(term.id);
    expect(worker.queued).toEqual(["先の指示", "後の指示"]);
    expect(worker.held).toBe(1);
  });

  it("動いているチーフに頼んだレビューは、頼むときに付けた名前の作業案が届くまで届いたことにしない", async () => {
    const arrived = vi.fn();
    expect(await repos.askChiefToReview(repo.id, "/r", null, "境界も", "claude", arrived)).toBe(true);
    const key = /review-[0-9a-f]{8}/.exec(repos.chiefTerm()!.paste!.text)![0];
    // 同じ worktree の、別の依頼のレビュー
    await fake.send("plan", "", "", planOf([{ ...impl, name: "other", role: "review" }]));
    expect(arrived).not.toHaveBeenCalled();
    await fake.send("plan", "", "", planOf([{ ...impl, name: "rev", role: "review" }], key));
    expect(arrived).toHaveBeenCalledOnce();
  });

  it("戻した指示の実行回から遅れて報告が届いたら、同じ指示を渡し直さない", async () => {
    const worker = await startWorker();
    repos.markExited(repo.id, "/r", worker.termId!);
    await fake.send("message", "fix", "impl", "もう一度");
    const second = worker.termId!;
    repos.markExited(repo.id, "/r", second);
    await fake.send("report", "w1-r2", "done", "できました");
    expect(worker.phase).toBe("done");
    expect(worker.termId).toBe(second);
    expect(worker.queued).toHaveLength(0);
  });

  it("承認待ちの担当に貼った指示は、前の作業が再開しただけでは渡ったことにしない", async () => {
    const worker = await startWorker();
    const term = repos.workerTerm(worker)!;
    status(term.id, "blocked");
    await fake.send("message", "fix", "impl", "続き");
    await repos.pasteQueued("fix", "impl");
    status(term.id, "working");
    repos.markExited(repo.id, "/r", term.id);
    expect(worker.queued).toEqual(["続き"]);
  });

  it("担当への指示の送り先に、チーフのターミナルを混ぜない", () => {
    const prefs = { agentCli: "claude" as const, setAgentCli: vi.fn() };
    const targets = agentTargets(repos, prefs, repo.id, "/r", false);
    expect(targets.options.some((o) => o.value === `term:${chief().termId}`)).toBe(false);
    expect(targets.initial).toBe("new:claude");
  });

  it("ほかのワークスペースの担当が作業している worktree には、担当を割り当てない", async () => {
    const elsewhere = new Fake();
    const other = new Repos(elsewhere.backend);
    await other.open({ distro: null, path: "/r" });
    other.workerElsewhere = (distro, path) => (repos.hasWorker(distro, path) ? "作業 1" : null);
    expect(await other.startChief(other.list[0].id, "claude")).toBe(true);
    await elsewhere.send("plan", "", "", planOf([impl]));
    const waiting = other.chiefs.current!.requests[0];

    // 確認を待つ間に始まったら、承認しても起動しない
    const worker = await startWorker();
    await other.approvePlan("fix", waiting.plan!.id);
    expect(waiting.workers[0]).toMatchObject({ phase: "failed", termId: null });
    await elsewhere.send("plan", "", "", planOf([impl], "second"));
    expect(elsewhere.inbox()).toContain("作業 1");
    expect(other.chiefs.current!.requests).toHaveLength(1);

    // 終われば割り当てられる
    await fake.send("report", "w1-r1", "done", "x");
    expect(worker.phase).toBe("done");
    await elsewhere.send("plan", "", "", planOf([impl], "second"));
    expect(other.chiefs.current!.requests).toHaveLength(2);
  });

  describe("リポジトリが 2 つあるとき", () => {
    let web: Repo;
    beforeEach(async () => {
      fake.others["/web"] = ["/web"];
      await repos.open({ distro: null, path: "/web" });
      web = repos.list[1];
      await vi.waitFor(() => expect(web.status?.kind).toBe("repo"));
    });

    it("増えたことをチーフに伝え、どちらの worktree にも担当を起動する", async () => {
      await fake.send("plan", "", "", planOf([impl, { ...impl, name: "front", worktree: "/web" }]));
      expect(fake.inbox()).toContain("- /r\n- /web");
      await repos.approvePlan("fix", request().plan!.id);
      const [back, front] = request().workers;
      expect(back.repo).toBe("/r");
      expect(front.repo).toBe("/web");
      expect(repo.groups.flatMap((g) => g.terms).some((t) => t.id === back.termId)).toBe(true);
      expect(web.groups.flatMap((g) => g.terms).some((t) => t.id === front.termId)).toBe(true);
    });

    it("どちらのリポジトリを選んでいても同じチーフに頼み、起動し直せば両方を指示文に入れる", async () => {
      const id = chief().id;
      expect(await repos.startChief(web.id, "claude")).toBe(true);
      expect(chief().repoId).toBe(repo.id);
      repos.markExited(repo.id, "/r", chief().termId!);
      expect(await repos.startChief(web.id, "claude")).toBe(true);
      expect(chief()).toMatchObject({ id, repoId: web.id, known: ["/web", "/r"] });
      expect(repos.chiefTerm()!.command).toContain("--add-dir '/r'");
    });

    it("新しい worktree は、作るリポジトリが書いてあるときだけ受け付ける", async () => {
      const fresh = { ...impl, worktree: "/web-x", create: true };
      await fake.send("plan", "", "", planOf([fresh]));
      expect(chief().requests).toHaveLength(0);
      await fake.send("plan", "", "", planOf([{ ...fresh, repo: "/web" }]));
      await repos.approvePlan("fix", request().plan!.id);
      fake.others["/web"].push("/web-x");
      fake.owners["/web-x"] = "/web";
      await fake.send("ready", "fix", "impl");
      expect(web.groups.some((g) => g.path === "/web-x")).toBe(true);
    });

    it("片方を閉じても、もう片方の担当とチーフは残す", async () => {
      await fake.send("plan", "", "", planOf([impl, { ...impl, name: "front", worktree: "/web" }]));
      await repos.approvePlan("fix", request().plan!.id);
      repos.closeRepo(web.id);
      expect(request().workers.map((w) => w.phase)).toEqual(["running", "failed"]);
      expect(request().workers.map((w) => w.stopped)).toEqual([false, true]);
      expect(repos.chiefTerm()).toBeDefined();
      expect(fake.chief.close).not.toHaveBeenCalled();
    });

    it("チーフを起動し直している間に起動先を閉じても、残っている担当の受け渡しのフォルダは消さない", async () => {
      await startWorker();
      repos.markExited(repo.id, "/r", chief().termId!);
      const starting = repos.startChief(web.id, "claude");
      repos.closeRepo(web.id);
      expect(await starting).toBe(false);
      expect(fake.chief.close).not.toHaveBeenCalled();
      expect(chief().requests).toHaveLength(1);
    });

    it("承認した worktree のパスが別のリポジトリのものになったら、もう一度確認する", async () => {
      fake.others["/web"].push("/wt");
      fake.owners["/wt"] = "/web";
      const w = { ...impl, worktree: "/wt" };
      await fake.send("plan", "", "", planOf([w]));
      await repos.approvePlan("fix", request().plan!.id);
      expect(request().workers[0]).toMatchObject({ repo: "/web", phase: "running" });
      fake.others["/web"] = ["/web"];
      fake.paths = ["/r", "/wt"];
      await fake.send("plan", "", "", planOf([{ ...w, name: "qa" }]));
      expect(request().workers).toHaveLength(1);
      expect(request().plan).not.toBeNull();
      // 承認の後にパスが使い直されていたら、元の一覧に登録が残っていても気づく
      fake.others["/web"].push("/wt2");
      await fake.send("plan", "", "", planOf([{ ...w, name: "late", worktree: "/wt2" }], "late"));
      fake.owners["/wt2"] = "/r";
      const late = chief().requests[1];
      await repos.approvePlan("late", late.plan!.id);
      expect(late.workers[0]).toMatchObject({ phase: "failed", termId: null });
      // 前の担当も、別のリポジトリの中では起動し直さない
      repos.closeTerminal(request().workers[0].termId!);
      await repos.retryWorker("fix", "impl");
      expect(request().workers[0].phase).toBe("failed");
    });

    it("チーフと同じディストリビューションのリポジトリがなくなったら終え、残ったリポジトリで起動できる", async () => {
      await startWorker();
      repo.distro = "Debian";
      chief().distro = "Debian";
      expect(repos.losesRequests(web.id)).toBe(false);
      expect(repos.losesRequests(repo.id)).toBe(true);
      // git でないフォルダが残っていても、チーフは残さない
      fake.others["/plain"] = ["/plain"];
      await repos.open({ distro: "Debian", path: "/plain" });
      const plain = repos.list[2];
      await vi.waitFor(() => expect(plain.status).not.toBeNull());
      plain.status = { kind: "not_git" };
      repos.closeRepo(repo.id);
      expect(repos.chiefs.current).toBeNull();
      expect(await repos.startChief(web.id, "claude")).toBe(true);
    });
  });

  it("報告せずに終わったら失敗にし、終わった後の追加の指示では起動し直す", async () => {
    const worker = await startWorker();
    const first = worker.termId!;
    repos.markExited(repo.id, "/r", first);
    expect(worker.phase).toBe("failed");
    expect(fake.inbox()).toContain("報告せずに終わりました");
    await fake.send("message", "fix", "impl", "もう一度");
    expect(worker.phase).toBe("running");
    expect(worker.termId).not.toBe(first);
    expect(fake.written.some((f) => f.name === "w1/tasks/w1-r2" && f.text.includes("もう一度"))).toBe(true);
  });

  it("同じ名前の知らせが続けて届いても、1 回だけ扱う", async () => {
    await startWorker();
    await fake.send("report", "w1-r1", "done", "x", "same");
    await fake.send("report", "w1-r1", "done", "x", "same");
    expect(request().workers[0].runs[0].reports).toHaveLength(1);
  });

  it("リポジトリを閉じたら、受け渡しのフォルダを片付ける", () => {
    repos.closeRepo(repo.id);
    expect(fake.chief.close).toHaveBeenCalledTimes(1);
    expect(repos.chiefs.current).toBeNull();
  });

  it("差分からの質問は、チーフが指示を待っていれば送り、見ている差分を残して隣の区画に出す", () => {
    const prefs = { agentCli: "claude" as const, setAgentCli: vi.fn() };
    expect(agentTargets(repos, prefs, repo.id, "/r").initial).toBe("chief");
    const term = repos.chiefTerm()!;
    status(term.id, "idle");
    repos.openDiff("/r", { path: "a.ts", orig: null, kind: "M" } as never, false, null);
    const doc = repos.focusedPane!.activeDocId;
    expect(doc).not.toBeNull();
    expect(sendToAgent(repos, prefs, repo.id, "/r", { text: "合ってる？", summary: "" }, "chief")).toBe(true);
    expect(term.paste?.submit).toBeDefined();
    expect(term.paste!.text).toContain('"worktree":"/r"');
    expect(term.paste!.text).toContain("合ってる？");
    expect(repos.panes).toHaveLength(2);
    expect(repos.panes.some((p) => p.activeDocId === doc)).toBe(true);
    expect(repos.visible(term)).toBe(true);
  });

  it("チーフが作業中なら、質問は入力欄に貼るだけにする", () => {
    const term = repos.chiefTerm()!;
    status(term.id, "working");
    expect(repos.askChief(repo.id, "/r", "質問")).toBe(true);
    expect(term.paste?.submit).toBeUndefined();
  });

  it("頼み方の例は、チーフのターミナルに、入力するまでの間だけ出す", () => {
    const term = repos.chiefTerm()!;
    const other = terms().find((t) => t.id !== term.id)!;
    expect(chiefExamples(repos, repo, term).length).toBeGreaterThan(1);
    expect(chiefExamples(repos, repo, other)).toEqual([]);
    repos.markTouched(repo.id, "/r", term.id);
    expect(chiefExamples(repos, repo, term)).toEqual([]);
  });

  it("依頼の全文を 1 つのタブで開き、一覧から外すと閉じる", async () => {
    await fake.send("plan", "", "", planOf([impl]));
    repos.openRequest(repo.id, "fix", "直す");
    repos.openRequest(repo.id, "fix", "直す");
    const docs = () => repos.panes.flatMap((p) => p.docs);
    expect(docs()).toMatchObject([{ kind: "request", path: "fix", title: "直す" }]);
    // チーフのターミナルは隠さない
    const term = repos.chiefTerm()!;
    expect(repos.pane(term.pane)?.activeDocId).toBeNull();
    // アプリを閉じると依頼は消えるので、保存しない
    expect(JSON.stringify(repos.entries())).not.toContain('"request"');
    repos.dismissRequest("fix");
    expect(docs()).toHaveLength(0);
  });

  it("全文を見たら、まとめも担当の報告も見たことにする", async () => {
    const worker = await startWorker();
    await fake.send("report", "w1-r1", "done", "できました");
    await fake.send("finish", "fix", "", "まとめ");
    expect(worker.seen).toBe(false);
    repos.markRequestSeen("fix");
    expect(worker.seen).toBe(true);
    expect(chief().requests[0].seen).toBe(true);
  });

  it("知らせの受け取りは、1 回の失敗では出さず、続いたら出す", async () => {
    vi.useFakeTimers();
    try {
      fake.chief.poll.mockRejectedValueOnce(new Error("30 秒")).mockRejectedValueOnce(new Error("30 秒"));
      fake.wake!({ unread: 0, messages: [], states: [] });
      await vi.advanceTimersByTimeAsync(0);
      expect(chief().error).toBe("");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(chief().error).toContain("30 秒");
      fake.wake!({ unread: 0, messages: [], states: [] });
      await vi.advanceTimersByTimeAsync(0);
      expect(chief().error).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("作業中の担当を閉じるときは確かめ、裏で続ければ止めない", async () => {
    const worker = await startWorker();
    const term = repos.workerTerm(worker)!;
    repos.showWorker("fix", "impl");
    expect(term.pane).not.toBeNull();

    const canceled = closeTerminal(repos, term);
    expect(confirmRequest()?.alt).toBeTruthy();
    answerConfirm(false);
    await canceled;
    expect(term.pane).not.toBeNull();

    const kept = closeTerminal(repos, term);
    answerConfirm(true);
    await kept;
    expect(repos.workerTerm(worker)).toBe(term);
    expect(term.pane).toBeNull();
    expect(worker.phase).toBe("running");
    expect(repos.panes.every((p) => p.activeTermId !== term.id)).toBe(true);
    // 左の一覧からまた開ける
    repos.showWorker("fix", "impl");
    expect(term.pane).not.toBeNull();

    const stopped = closeTerminal(repos, term);
    answerConfirm(false, true);
    await stopped;
    expect(repos.workerTerm(worker)).toBeUndefined();
    expect(worker.phase).toBe("failed");
  });

  it("チーフを閉じるときは、手が空いていても確かめる。何も頼んでいなければ確かめない", async () => {
    const chiefId = chief().termId!;
    expect(repos.closingStops(chiefId)).toBeNull();
    const worker = await startWorker();
    expect(repos.closingStops(chiefId)).toMatchObject({ kind: "chief", busy: true });
    await fake.send("report", "w1-r1", "done", "直しました");
    expect(repos.closingStops(chiefId)).toMatchObject({ kind: "chief", busy: false });

    // 報告の済んだ担当は確かめない
    await closeTerminal(repos, repos.workerTerm(worker)!);
    expect(confirmRequest()).toBeNull();
    expect(repos.workerTerm(worker)).toBeUndefined();

    const closing = closeTerminal(repos, repos.chiefTerm()!);
    expect(confirmRequest()?.points[0]).toContain("会話は残りません");
    answerConfirm(true);
    await closing;
    expect(repos.chiefTerm()?.pane).toBeNull();
  });

  it("アプリを閉じるとき、チーフに頼んだものがあれば確かめる", async () => {
    const workspaces = { opened: [{ repos }] } as never;
    expect(await confirmQuit(workspaces)).toBe(true);
    await startWorker();
    const asked = confirmQuit(workspaces);
    expect(confirmRequest()?.points[0]).toContain("担当 1 人");
    answerConfirm(false);
    expect(await asked).toBe(false);
    // 依頼の記録は残るので、動いているものがなければ確かめない
    repos.closeTerminal(request().workers[0].termId!);
    repos.closeTerminal(chief().termId!);
    expect(await confirmQuit(workspaces)).toBe(true);
  });

  /** 記録を書き、アプリを開き直したものとして読み直す */
  async function reopen() {
    await repos.flushChief();
    const text = fake.written.filter((f) => f.name === "record.json").at(-1)!.text;
    const entry = repos.chiefEntry();
    fake = new Fake();
    fake.chief.load.mockResolvedValue(text);
    repos = new Repos(fake.backend);
    await repos.open({ distro: null, path: "/r" });
    repo = repos.list[0];
    await vi.waitFor(() => expect(repo.status?.kind).toBe("repo"));
    repos.restoreChief(entry);
    expect(repos.chiefEntry()).toEqual(entry);
    await repos.loadPrevious();
  }

  it("開き直すと依頼を止まったまま並べ、閉じる直前の報告を受け取り、前の会話の続きから始める", async () => {
    await fake.send("plan", "", "", planOf([impl, { ...impl, name: "qa", role: "qa" }]));
    await repos.approvePlan("fix", request().plan!.id);
    await fake.send("state", "chief", "idle", "chief-1");
    await fake.send("state", "w1-r1", "idle", "work-1");
    await fake.send("state", "w2-r1", "idle", "work-2");
    await reopen();
    expect(terms().some((t) => t.command)).toBe(false);
    const [one, two] = request().workers;
    expect([one.phase, two.phase]).toEqual(["interrupted", "interrupted"]);
    expect(attentionCount(chief())).toBe(0);
    await fake.send("report", "w1-r1", "done", "直した", "late");
    expect(one).toMatchObject({ phase: "done", stopped: false });

    await repos.retryWorker("fix", "qa");
    expect(repos.workerTerm(two)?.command).toContain("claude --resume work-2 ");
    expect(fake.written.find((f) => f.name === "w2/tasks/w2-r2")?.text).toContain("その会話の続き");

    expect(await repos.startChief(repo.id, "claude")).toBe(true);
    expect(repos.chiefTerm()?.command).toContain("claude --resume chief-1 ");
    expect(fake.inbox()).toContain("前の会話の続きです");
    expect(chief().wakeAt).not.toBeNull();
  });

  it("読まれないまま受け渡しのフォルダが消えても、前のチーフを続けたら読むよう頼む", async () => {
    await startWorker();
    await fake.send("state", "chief", "idle", "chief-1");
    await reopen();
    const poll = async (unread: number) => {
      await vi.waitFor(() => expect(fake.wake).not.toBeNull());
      const wake = fake.wake!;
      fake.wake = null;
      wake({ unread, messages: [], states: [] });
      await vi.waitFor(() => expect(fake.wake).not.toBeNull());
    };
    // 続けるまでに時間が空く
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    await poll(0);
    clock.mockRestore();
    expect(await repos.startChief(repo.id, "claude")).toBe(true);
    const term = repos.chiefTerm()!;
    expect(term.command).toContain("claude --resume chief-1 ");
    status(term.id, "idle");
    await poll(1);
    expect(term.paste?.text).toContain("inbox");
  });

  it("終わった担当の会話を、状態を変えずに開き直せる", async () => {
    const worker = await startWorker();
    await fake.send("state", "w1-r1", "idle", "work-1");
    expect(repos.canOpenConversation(worker)).toBe(false);
    await fake.send("report", "w1-r1", "done", "直した");
    expect(repos.canOpenConversation(worker)).toBe(false);
    repos.closeTerminal(worker.termId!);
    expect(repos.canOpenConversation(worker)).toBe(true);

    const notes = fake.inbox();
    const count = terms().length;
    const before = fake.written.length;
    // 続けて押しても 1 つだけ開く
    await Promise.all([repos.openConversation("fix", "impl"), repos.openConversation("fix", "impl")]);
    expect(terms()).toHaveLength(count + 1);
    const term = repos.workerTerm(worker)!;
    expect(term.command).toContain("claude --resume work-1 ");
    expect(fake.written.slice(before).map((f) => f.name)).toContain("w1/.agents/rules/meguri.md");
    expect(term.pane).not.toBeNull();
    expect(worker).toMatchObject({ phase: "done", problem: "" });
    expect(worker.runs).toHaveLength(1);
    expect(fake.inbox()).toBe(notes);

    // 後から届いた指示は、開いた会話に渡す
    status(term.id, "idle");
    const sending = fake.send("message", "fix", "impl", "ここも直して");
    await vi.waitFor(() => expect(term.paste?.text).toContain("w1-r2"));
    term.paste!.submit!(true);
    await sending;
    expect(worker.phase).toBe("running");
    expect(terms()).toHaveLength(count + 1);
  });

  it("止めた担当の会話を開いている間だけ、後から届いた指示を渡す", async () => {
    const worker = await startWorker();
    await fake.send("state", "w1-r1", "idle", "work-1");
    repos.closeTerminal(worker.termId!);
    expect(worker).toMatchObject({ phase: "failed", stopped: true });
    await repos.openConversation("fix", "impl");
    // 渡す前に閉じたら、裏で起動し直さない
    repos.closeTerminal(worker.termId!);
    const count = terms().length;
    expect(worker.stopped).toBe(true);
    await repos.openConversation("fix", "impl");
    const term = repos.workerTerm(worker)!;
    // 作業中なら、終わってから渡すと伝える
    status(term.id, "working");
    await fake.send("message", "fix", "impl", "続き");
    expect(fake.inbox()).toContain("今の作業が終わったら渡します");
    expect(fake.inbox()).not.toContain("利用者が止めたので");
    status(term.id, "idle");
    await vi.waitFor(() => expect(term.paste?.text).toContain("w1-r2"));
    term.paste!.submit!(true);
    await vi.waitFor(() => expect(worker.delivering).toBe(false));
    expect(worker.queued).toHaveLength(0);
    repos.closeTerminal(term.id);
    await fake.send("message", "fix", "impl", "さらに");
    expect(fake.inbox()).toContain("利用者が止めたので");
    expect(worker.queued.length).toBeGreaterThan(0);
    expect(terms()).toHaveLength(count);
  });

  it("開いた会話を閉じても、担当は完了のままで、また開ける", async () => {
    const worker = await startWorker();
    await fake.send("state", "w1-r1", "idle", "work-1");
    await fake.send("report", "w1-r1", "done", "直した");
    await reopen();
    const again = request().workers[0];
    await repos.openConversation("fix", "impl");
    expect(repos.workerTerm(again)?.command).toContain("claude --resume work-1 ");
    repos.markExited(repo.id, "/r", again.termId!);
    expect(again).toMatchObject({ phase: "done", session: worker.session });
    expect(repos.canOpenConversation(again)).toBe(true);
    // 承認したものと違う場所になっていたら開かない
    fake.owners["/r"] = "/elsewhere";
    const count = terms().length;
    await repos.openConversation("fix", "impl");
    expect(terms()).toHaveLength(count);
  });

  it("報告が届いたら、チーフと担当の会話で使ったトークン数を取り直す", async () => {
    const worker = await startWorker();
    await fake.send("state", "chief", "idle", "c-1");
    await fake.send("state", "w1-r1", "idle", "w-1");
    fake.chief.usage.mockResolvedValue([
      { id: "c-1", input: 10, cached: 4, output: 1 },
      { id: "w-1", input: 1500, cached: 0, output: 20 },
    ]);
    await fake.send("report", "w1-r1", "done", "直した");
    expect(fake.chief.usage).toHaveBeenCalledWith(null, [
      { cli: "claude", id: "c-1" },
      { cli: "claude", id: "w-1" },
    ]);
    expect(tokenCount(repos.chiefs.tokens(worker.conversations)!)).toBe("1.5k");
    expect(repos.chiefs.tokens(chief().conversations)).toEqual({ input: 10, cached: 4, output: 1 });
    expect(repos.chiefs.tokens([])).toBeNull();
  });

  it("開き直した後に、扱い終えた知らせをもう一度扱わない", async () => {
    await startWorker();
    await fake.send("report", "w1-r1", "done", "直した", "n1");
    await reopen();
    await fake.send("report", "w1-r1", "done", "直した", "n1");
    expect(request().workers[0].runs[0].reports).toHaveLength(1);
  });

  it("開き直しただけでは、残っていた知らせで担当を起動しない", async () => {
    await startWorker();
    const make = { ...impl, name: "new", worktree: "/r-new", create: true };
    await fake.send("plan", "", "", planOf([make], "other"));
    await repos.approvePlan("other", chief().requests[1].plan!.id);
    await reopen();
    fake.paths = ["/r", "/r-new"];
    await fake.send("ready", "other", "new");
    await fake.send("message", "fix", "impl", "続き");
    await fake.send("plan", "", "", planOf([{ ...impl, name: "qa", role: "qa" }]));
    expect(terms().some((t) => t.command)).toBe(false);
    const made = chief().requests[1].workers[0];
    expect(made.phase).toBe("interrupted");
    expect(request().workers[0].queued).toEqual(["続き"]);
    expect(request().plan?.workers[0].name).toBe("qa");
    await repos.retryWorker("other", "new");
    expect(made.phase).toBe("running");
  });

  it("記録に残すまで CLI の知らせを消さず、残せたら一度だけ扱って消す", async () => {
    await startWorker();
    vi.useFakeTimers();
    try {
      fake.chief.write.mockImplementation(async (_d, _id, files) => {
        if (files.some((f) => f.name === "record.json")) throw new Error("x");
      });
      const report = { name: "n1", from: "w1", kind: "report", a: "w1-r1", b: "done", body: "直した" };
      const send = async () => {
        fake.wake!({ unread: 0, messages: [report], states: [] });
        await vi.advanceTimersByTimeAsync(6_000);
      };
      await send();
      expect(fake.chief.poll.mock.lastCall).toEqual([null, chief().id, [], 0]);
      fake.chief.write.mockResolvedValue(undefined);
      await send();
      expect(fake.chief.poll.mock.lastCall).toEqual([null, chief().id, ["n1"], 0]);
      expect(request().workers[0].runs[0].reports).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("担当の置ける知らせでは、claude の会話や、覚えたチーフの会話を変えない", async () => {
    await fake.send("session", "chief", "forged");
    expect(chief().session).toBeNull();
    chief().cli = "codex";
    await fake.send("session", "chief", "x-1");
    await fake.send("session", "chief", "forged");
    expect(chief().session).toBe("x-1");
    // 担当が動いている間でも、チーフのフォルダに置かれたものだけを使う
    await startWorker();
    chief().session = null;
    await fake.send("session", "chief", "x-2", "", "s1", "w1");
    expect(chief().session).toBeNull();
    await fake.send("session", "chief", "x-3");
    expect(chief().session).toBe("x-3");
  });

  it("担当は、チーフやほかの担当を名乗れない", async () => {
    await startWorker();
    await fake.send("plan", "", "", planOf([{ ...impl, name: "qa", role: "qa" }]));
    expect(request().workers).toHaveLength(2);
    const [first] = request().workers;
    const notes = fake.inbox();
    await fake.send("plan", "", "", planOf([{ ...impl, name: "more" }]), "f1", "w1");
    await fake.send("plan", "", "", planOf([impl], "other"), "f2", "w1");
    await fake.send("message", "fix", "impl", "仕込み", "f3", "w2");
    await fake.send("finish", "fix", "", "終わり", "f4", "w2");
    await fake.send("report", "w1-r1", "done", "偽の報告", "f5", "w2");
    await fake.send("report", "w1-r1", "done", "偽の報告", "f6", "w11");
    expect(chief().requests).toHaveLength(1);
    expect(request().workers).toHaveLength(2);
    expect(request().summary).toBeNull();
    expect(first.queued).toEqual([]);
    expect(first.runs[0].reports).toEqual([]);
    expect(fake.inbox()).toBe(notes);
  });

  it("承認した worktree でも、別の CLI の担当を足すときは確認する", async () => {
    await startWorker();
    await fake.send("plan", "", "", planOf([{ ...impl, name: "qa", role: "qa", cli: "codex" }]));
    expect(request().workers).toHaveLength(1);
    expect(request().plan).not.toBeNull();
    // 使えない案が届いても、確認を待っている案は取り下げない
    await fake.send("plan", "", "", planOf([{ ...impl, name: "qa2", worktree: "/none" }]));
    expect(request().plan?.workers[0].name).toBe("qa");
  });

  it("開き直した後は、受け渡しのフォルダを用意し終えてから担当を起動する", async () => {
    await startWorker();
    await reopen();
    const worker = request().workers[0];
    expect(fake.chief.open).toHaveBeenCalledTimes(1);
    fake.written = [];
    Object.assign(repos, { box: null });
    fake.chief.open.mockRejectedValueOnce(new Error("x"));
    await repos.retryWorker("fix", "impl");
    expect(worker.phase).toBe("failed");
    await repos.retryWorker("fix", "impl");
    expect(worker.phase).toBe("running");
    const names = fake.written.map((f) => f.name);
    expect(names.indexOf("w1/.agents/rules/meguri.md")).toBeLessThan(names.indexOf("w1/tasks/w1-r2"));
  });

  it("渡している最中に閉じた追加の指示も、開き直したら渡し直せる", async () => {
    const worker = await startWorker();
    await fake.send("report", "w1-r1", "done", "直した");
    status(worker.termId!, "idle");
    let done = () => {};
    fake.chief.write.mockImplementationOnce(() => new Promise<void>((resolve) => (done = resolve)) as never);
    worker.queued.push("続き");
    const sending = repos.pasteQueued("fix", "impl");
    expect(worker.queued).toEqual([]);
    await reopen();
    done();
    await sending;
    expect(request().workers[0]).toMatchObject({ queued: ["続き"], held: 0, stopped: true });
    // 前の実行回の報告が遅れて届いても、まだ渡していない指示は消さない
    await fake.send("report", "w1-r1", "done", "遅れた");
    expect(request().workers[0].queued).toEqual(["続き"]);
  });

  it("前の会話の場所を閉じていれば続きを出さず、新しいチーフには引き継ぎを読ませる", async () => {
    await startWorker();
    await fake.send("state", "chief", "idle", "chief-1");
    await reopen();
    expect(repos.resumesChief()).toBe(true);
    expect(fake.written.some((f) => f.name === "chief/.agents/rules/meguri.md")).toBe(true);
    chief().cwd = "/gone";
    expect(repos.resumesChief()).toBe(false);
    await repos.startChief(repo.id, "claude", "", null, true);
    expect(chief().wakeAt).not.toBeNull();
  });

  it("渡している途中で閉じた指示を、開き直してから二度受け取らない", async () => {
    const worker = await startWorker();
    status(worker.termId!, "idle");
    await vi.waitFor(() => expect(fake.wake).not.toBeNull());
    let written = () => {};
    fake.chief.write.mockImplementationOnce(() => new Promise<void>((resolve) => (written = resolve)) as never);
    const message = { name: "n9", from: "chief", kind: "message", a: "fix", b: "impl", body: "続き" };
    fake.wake!({ unread: 0, messages: [message], states: [] });
    await vi.waitFor(() => expect(worker.sending).toEqual(["続き"]));
    await reopen();
    written();
    await fake.send("message", "fix", "impl", "続き", "n9");
    expect(request().workers[0].queued).toEqual(["続き"]);
  });

  it("消している間は前のチーフを読まない", async () => {
    repos.endChief();
    fake.chief.load.mockRejectedValueOnce(new Error("x"));
    repos.restoreChief({ id: "old", distro: null });
    expect(await repos.loadPrevious()).toBe(false);
    let closed = () => {};
    fake.chief.close.mockImplementationOnce(() => new Promise<void>((resolve) => (closed = resolve)));
    const discarding = repos.discardPrevious();
    const loads = fake.chief.load.mock.calls.length;
    const loading = repos.loadPrevious();
    closed();
    await discarding;
    expect(await loading).toBe(true);
    expect(fake.chief.load).toHaveBeenCalledTimes(loads);
    expect(repos.chiefEntry()).toBeNull();
  });

  it("読み取れない記録は、利用者が消すまで残す", async () => {
    repos.endChief();
    fake.chief.load.mockResolvedValue("{");
    repos.restoreChief({ id: "old", distro: null });
    expect(await repos.startChief(repo.id, "claude")).toBe(false);
    expect(fake.chief.close).not.toHaveBeenCalledWith(null, "old");
    fake.chief.close.mockRejectedValueOnce(new Error("x"));
    await repos.discardPrevious();
    expect(repos.chiefEntry()?.id).toBe("old");
    await repos.discardPrevious();
    expect(fake.chief.close).toHaveBeenCalledWith(null, "old");
    expect(await repos.startChief(repo.id, "claude")).toBe(true);
  });

  it("前の会話を開けなければ、次は新しい会話に引き継ぐ", async () => {
    await startWorker();
    await fake.send("state", "chief", "idle", "chief-1");
    await reopen();
    await repos.startChief(repo.id, "claude");
    repos.markExited(repo.id, "/r", chief().termId!);
    expect(chief().session).toBeNull();
    await repos.startChief(repo.id, "claude");
    expect(repos.chiefTerm()?.command).not.toContain("--resume");
    // 動き出した後に終わったなら、会話は残っている
    await fake.send("state", "chief", "idle", "chief-2");
    repos.markExited(repo.id, "/r", chief().termId!);
    await repos.startChief(repo.id, "claude");
    status(chief().termId!, "idle");
    repos.markExited(repo.id, "/r", chief().termId!);
    expect(chief().session).toBe("chief-2");
    await repos.startChief(repo.id, "claude", "", null, true);
    expect(repos.chiefTerm()?.command).not.toContain("--resume");
  });

  it("前のチーフの記録を読めなければ、置き場所を残して新しく始めない", async () => {
    repos.endChief();
    fake.chief.load.mockRejectedValueOnce(new Error("x"));
    repos.restoreChief({ id: "old", distro: null });
    expect(await repos.startChief(repo.id, "claude")).toBe(false);
    expect(repos.chiefEntry()?.id).toBe("old");
    // 記録がなければ、片付けて新しく始める
    expect(await repos.startChief(repo.id, "claude")).toBe(true);
    expect(chief().id).not.toBe("old");
  });

  it("書けるのを待つ間に止めた担当の worktree は、チーフに作らせない", async () => {
    const make = (name: string) => ({ ...impl, name, worktree: `/r-${name}`, create: true });
    await fake.send("plan", "", "", planOf([make("a"), make("b")]));
    fake.chief.write.mockRejectedValueOnce(new Error("x"));
    await repos.approvePlan("fix", request().plan!.id);
    request().workers[0].stopped = true;
    await fake.send("state", "chief", "idle");
    expect(fake.inbox()).toContain("/r-b を作り");
    expect(fake.inbox()).not.toContain("/r-a を作り");
  });

  it("まとめて閉じるとき、裏で続けるのは作業中の担当だけにする", async () => {
    const worker = await startWorker();
    const term = repos.workerTerm(worker)!;
    const other = terms().find((t) => t !== term && t.id !== chief().termId)!;
    const closing = closeTerminals(repos, [term, other]);
    answerConfirm(true);
    await closing;
    expect(terms()).toContain(term);
    expect(terms()).not.toContain(other);
  });

  it("失敗した担当を、同じ依頼文の新しい実行回で起動し直す", async () => {
    const worker = await startWorker();
    expect(repos.canRetry(worker)).toBe(false);
    const first = worker.termId!;
    repos.closeTerminal(first);
    expect(repos.canRetry(worker)).toBe(true);
    // 続けて押しても 1 つだけ起動する
    await Promise.all([repos.retryWorker("fix", "impl"), repos.retryWorker("fix", "impl")]);
    expect(worker.phase).toBe("running");
    expect(worker.termId).not.toBe(first);
    expect(worker.runs.map((r) => r.id)).toEqual(["w1-r1", "w1-r2"]);
    const task = fake.written.find((f) => f.name === "w1/tasks/w1-r2")!.text;
    expect(task).toContain("直す");
    expect(task).toContain("前のセッションが終わった");
    expect(fake.inbox()).toContain("起動し直しました");
    // 止まる前の実行回から遅れて届いた報告で、完了にしない
    await fake.send("report", "w1-r1", "done", "古い");
    expect(worker.phase).toBe("running");
  });

  it("担当のターミナルを裏に回しても閉じても、同じ区画の依頼の全文に戻る", async () => {
    await fake.send("plan", "", "", planOf([impl, { ...impl, name: "qa", role: "qa" }]));
    await repos.approvePlan("fix", request().plan!.id);
    const [first, second] = request().workers;
    repos.openRequest(repo.id, "fix", "直す");
    const pane = repos.panes.find((p) => p.docs.length > 0)!;
    const page = pane.docs[0].id;
    for (const w of [first, second]) {
      repos.workerTerm(w)!.pane = pane.id;
      repos.selectTerminal(w.termId!);
    }
    expect(pane.activeDocId).toBeNull();
    // ほかのターミナルが残っていても
    repos.hideTerminal(second.termId!);
    expect(pane.activeDocId).toBe(page);
    // 最後のターミナルでも
    repos.selectTerminal(first.termId!);
    for (const t of repos.termsIn(pane)) if (t.id !== first.termId) t.pane = null;
    repos.closeTerminal(first.termId!);
    expect(repos.panes).toContain(pane);
    expect(pane.activeDocId).toBe(page);
  });

  it("担当の報告が届いたら、指示を待っているチーフに 1 回だけ続きを頼む", async () => {
    await startWorker();
    const term = repos.chiefTerm()!;
    chief().wakeAt = null;
    status(term.id, "working");
    await fake.send("report", "w1-r1", "done", "直しました");
    chief().unread = 1;
    expect(term.paste).toBeNull();
    // 打ちかけの文があれば送らない
    repos.markDraft(repo.id, "/r", term.id);
    status(term.id, "idle");
    expect(term.paste).toBeNull();
    term.draft = false;
    status(term.id, "idle");
    expect(term.paste?.text).toContain("利用者の返事ではありません");
    term.paste = null;
    status(term.id, "idle");
    expect(term.paste).toBeNull();
  });

  it("報告せずに終わった担当は知らせ、利用者が閉じた担当では起こさない", async () => {
    const worker = await startWorker();
    chief().wakeAt = null;
    repos.closeTerminal(worker.termId!);
    expect(chief().wakeAt).toBeNull();
    await repos.retryWorker("fix", "impl");
    repos.markExited(repo.id, "/r", worker.termId!);
    expect(chief().wakeAt).not.toBeNull();
  });
});
