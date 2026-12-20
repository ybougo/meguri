import { describe, expect, it, vi } from "vitest";
import { discardAllQuestion } from "$lib/domain/changes";

vi.mock("$lib/i18n/i18n.svelte", () => ({
  tr: (s: string, ...v: unknown[]) => s.replace(/\{(\d+)\}/g, (_, i) => String(v[Number(i)])),
}));

const change = (path: string, over: Record<string, unknown> = {}) =>
  ({ path, orig: null, kind: "M", staged: false, display_only: false, submodule: false, ...over }) as never;

describe("まとめて破棄する確認", () => {
  it("選んだものと一覧のすべてで文を分け、破棄できないものは除いて数える", () => {
    const list = [change("a.txt"), change("sub", { submodule: true }), change("b.txt")];
    expect(discardAllQuestion(list)?.message).toContain("選んだ 2 件");
    const all = discardAllQuestion(list, true);
    expect(all?.message).toContain("一覧のすべて（2 件）");
    expect(all?.files).toEqual(["a.txt", "b.txt"]);
    // すべて破棄なら 1 件でも同じ文で、選んだ 1 件なら 1 つのファイルの確認
    expect(discardAllQuestion([change("a.txt")], true)?.message).toContain("一覧のすべて（1 件）");
    expect(discardAllQuestion([change("a.txt")])?.files).toEqual([]);
    expect(discardAllQuestion([change("sub", { submodule: true })], true)).toBeNull();
  });
});
