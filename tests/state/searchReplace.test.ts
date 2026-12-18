import { describe, expect, it, vi } from "vitest";
import { replaceResults, type ReplaceBackend } from "$lib/state/searchReplace";

vi.mock("$lib/i18n/i18n.svelte", () => ({ tr: (s: string) => s }));

const hit = (line: number, text: string) => ({ line, text, clipped: false });

describe("全文検索の置換", () => {
  it("ファイルごとに置き換え、保存していない・検索後に変わった・書くまでに変わったものは飛ばす", async () => {
    const files: Record<string, { text: string; mtime: number }> = {
      "/r/a.ts": { text: "foo\nbar\n", mtime: 1 },
      "/r/b.ts": { text: "foo changed\n", mtime: 1 },
      "/r/c.ts": { text: "foo\n", mtime: 1 },
      "/r/d.ts": { text: "foo\n", mtime: 1 },
    };
    const backend = {
      read: vi.fn(async (_d: string, path: string) => ({ ...files[path], lossy: false, real: null })),
      write: vi.fn(async (_d: string, path: string, text: string, expected: number) => {
        // d.ts は読んでから書くまでにエージェントが書き換えた
        if (path === "/r/d.ts") throw new Error("conflict");
        expect(expected).toBe(files[path].mtime);
        files[path] = { text, mtime: 2 };
        return 2;
      }),
    } satisfies ReplaceBackend;
    const result = await replaceResults(
      backend,
      [
        {
          distro: "Ubuntu",
          root: "/r",
          files: [
            { path: "a.ts", hits: [hit(1, "foo")] },
            { path: "b.ts", hits: [hit(1, "foo")] },
            { path: "c.ts", hits: [hit(1, "foo")] },
            { path: "d.ts", hits: [hit(1, "foo")] },
            { path: "e.ts", hits: [hit(1, "foo")] },
          ],
        },
      ],
      /foo/gu,
      "baz",
      false,
      (_distro, path) => path === "/r/c.ts",
    );
    expect(files["/r/a.ts"].text).toBe("baz\nbar\n");
    expect(files["/r/c.ts"].text).toBe("foo\n");
    expect(result.replaced).toBe(1);
    expect(result.files).toBe(1);
    expect(result.skipped.map((s) => s.path)).toEqual(["/r/b.ts", "/r/c.ts", "/r/d.ts", "/r/e.ts"]);
    expect(result.skipped[0].reason).toBe("検索した後に書き換えられた");
    expect(result.skipped[1].reason).toBe("保存していない変更がある");
  });
});
