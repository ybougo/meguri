import { describe, expect, it, vi } from "vitest";
import { replaceResults, unsavedChecker, type ReplaceBackend } from "$lib/state/searchReplace";

vi.mock("$lib/i18n/i18n.svelte", () => ({ tr: (s: string) => s }));

const hit = (line: number, text: string, clipped = false) => ({ line, text, clipped });

function backend(files: Record<string, string>, real: Record<string, string> = {}) {
  return {
    read: vi.fn<ReplaceBackend["read"]>(async (_d, path) => ({
      text: files[path],
      mtime: 1,
      lossy: false,
      real: real[path] ?? null,
    })),
    write: vi.fn<ReplaceBackend["write"]>(async (_d, _root, path, original, text) => {
      // 読んだ後にほかで書き換えられていれば書かない（本物はバックエンドで中身を比べる）
      if (files[path] !== original) throw new Error("conflict");
      if (text.includes("!!")) return { incomplete: "書き込みの途中で失敗しました" };
      files[path] = text;
      return null;
    }),
  } satisfies ReplaceBackend;
}

describe("全文検索の置換", () => {
  it("ファイルごとに置き換え、保存していない・検索後に変わった・書くまでに変わった・リンクは飛ばす", async () => {
    const files: Record<string, string> = {
      "/r/a.ts": "foo\nbar\n",
      "/r/b.ts": "foo changed\n",
      "/r/c.ts": "foo\n",
      "/r/d.ts": "foo\n",
      "/r/l.ts": "foo\n",
    };
    const b = backend(files, { "/r/l.ts": "/elsewhere/l.ts" });
    // d.ts は読んでから書くまでにエージェントが書き換えた
    b.read.mockImplementation(async (_d, path) => {
      const text = files[path];
      if (path === "/r/d.ts") files[path] = "foo!\n";
      return { text, mtime: 1, lossy: false, real: path === "/r/l.ts" ? "/elsewhere/l.ts" : null };
    });
    const result = await replaceResults(
      b,
      [
        {
          distro: "Ubuntu",
          root: "/r",
          files: ["a", "b", "c", "d", "l"].map((n) => ({ path: `${n}.ts`, hits: [hit(1, "foo")] })),
        },
      ],
      /foo/gu,
      "baz",
      (_distro, path) => path === "/r/c.ts",
    );
    expect(files["/r/a.ts"]).toBe("baz\nbar\n");
    expect(files["/r/c.ts"]).toBe("foo\n");
    expect(files["/r/d.ts"]).toBe("foo!\n");
    expect(result).toMatchObject({ replaced: 1, files: 1 });
    expect(result.skipped.map((s) => s.path)).toEqual(["/r/b.ts", "/r/c.ts", "/r/d.ts", "/r/l.ts"]);
    expect(b.write.mock.calls[0].slice(0, 4)).toEqual(["Ubuntu", "/r", "/r/a.ts", "foo\nbar\n"]);
  });

  it("行ごとの置換でも、ファイルの一致したすべての行を確かめてから、その行だけを置き換える", async () => {
    const files = { "/r/a.ts": "foo 1\nfoo 2\n" };
    const b = backend(files);
    const run = (hits: ReturnType<typeof hit>[]) =>
      replaceResults(
        b,
        [{ distro: "U", root: "/r", files: [{ path: "a.ts", hits, only: 2 }] }],
        /foo/gu,
        "x",
        () => false,
      );
    // ほかの一致した行が検索の後に変わっていたら、選んだ行も置き換えない
    expect((await run([hit(1, "foo one"), hit(2, "foo 2")])).files).toBe(0);
    expect((await run([hit(1, "foo 1", true), hit(2, "foo 2")])).files).toBe(0);
    expect((await run([hit(1, "foo 1"), hit(2, "foo 2")])).replaced).toBe(1);
    expect(files["/r/a.ts"]).toBe("foo 1\nx 2\n");
  });

  it("読んでいる間に編集を始めたファイルも飛ばす", async () => {
    const files = { "/r/a.ts": "foo\n" };
    let dirty = false;
    const b = backend(files);
    b.read.mockImplementation(async () => {
      dirty = true;
      return { text: "foo\n", mtime: 1, lossy: false, real: null };
    });
    const result = await replaceResults(
      b,
      [{ distro: "U", root: "/r", files: [{ path: "a.ts", hits: [hit(1, "foo")] }] }],
      /foo/gu,
      "x",
      () => dirty,
    );
    expect(result.files).toBe(0);
    expect(files["/r/a.ts"]).toBe("foo\n");
  });

  it("書き始めた後に失敗したファイルは、飛ばしたものと分けて数える", async () => {
    const files = { "/r/a.ts": "foo\n" };
    const result = await replaceResults(
      backend(files),
      [{ distro: "U", root: "/r", files: [{ path: "a.ts", hits: [hit(1, "foo")] }] }],
      /foo/gu,
      "!!",
      () => false,
    );
    expect(result).toMatchObject({ files: 0, skipped: [], incomplete: [{ path: "/r/a.ts" }] });
  });

  it("保存していない変更は、リンクをたどった先でも見分け、調べている間に編集を始めたものも見分ける", async () => {
    let dirty = ["/r/link.txt"];
    const real = vi.fn(async (_d: string, p: string) => (p === "/r/link.txt" ? "/r/real.txt" : p));
    const unsaved = unsavedChecker(() => dirty, real);
    expect(await unsaved("U", "/r/real.txt")).toBe(true);
    expect(await unsaved("U", "/r/other.txt")).toBe(false);
    real.mockImplementationOnce(async (_d, p) => {
      dirty = ["/r/link.txt", "/r/other.txt"];
      return p;
    });
    expect(await unsaved("U", "/r/other.txt")).toBe(true);
  });
});
