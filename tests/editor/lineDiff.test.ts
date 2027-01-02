import { presentableDiff } from "@codemirror/merge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lineDiff, lineDiffConfig } from "$lib/editor/lineDiff";

/** 変更を当てて、A から B を作り直す */
function apply(a: string, b: string, changes: ReturnType<typeof lineDiff>): string {
  let out = "";
  let pos = 0;
  for (const c of changes) {
    out += a.slice(pos, c.fromA) + b.slice(c.fromB, c.toB);
    pos = c.toA;
  }
  return out + a.slice(pos);
}

/** lock ファイルのように、似た行が多く、離れた所の版がいくつも変わる文書 */
function lockFile(bump: boolean): string {
  const lines: string[] = [];
  for (let i = 0; i < 600; i++) {
    const version = bump && i % 5 === 0 ? `1.${i}.1` : `1.${i}.0`;
    lines.push(`    gem-${i} (${version})`, `      dep-${i % 7} (~> 1.0)`);
  }
  return lines.join("\n") + "\n";
}

describe("lineDiff", () => {
  // 時間の上限を超えると粗い結果に切り替わるので、機械の混み具合で結果が変わらないように時計を止める
  beforeEach(() => void vi.spyOn(Date, "now").mockReturnValue(1_000_000));
  afterEach(() => void vi.restoreAllMocks());

  it("変わった行だけを変更にする（離れた所が多く変わっても、まとめて 1 つにしない）", () => {
    const a = lockFile(false);
    const b = lockFile(true);
    const changes = lineDiff(a, b);
    expect(apply(a, b, changes)).toBe(b);
    expect(changes).toHaveLength(120);
    for (const c of changes) expect(c.toA - c.fromA).toBeLessThan(10);
  });

  it("既定の設定では粗い結果になる文書でも、表示用の差分が行ごとに分かれる", () => {
    const a = lockFile(false);
    const b = lockFile(true);
    expect(presentableDiff(a, b, { scanLimit: 500 }).length).toBeLessThan(120);
    const changes = presentableDiff(a, b, lineDiffConfig);
    expect(changes).toHaveLength(120);
  });

  it("行を足す・消す・最後の改行の有無を扱う", () => {
    const cases: [string, string][] = [
      ["", "a\nb\n"],
      ["a\nb\n", ""],
      ["a\nb\nc\n", "a\nc\n"],
      ["a\nc\n", "a\nb\nc\n"],
      ["a\nb", "a\nb\n"],
      ["x\ny\nz\n", "x\nY\nz\n"],
      ["日本語の行\n😀\n", "日本語の行です\n😀\n"],
    ];
    for (const [a, b] of cases) expect(apply(a, b, lineDiff(a, b))).toBe(b);
  });

  it("行の中の一部だけが変わったら、その文字だけを変更にする", () => {
    const changes = lineDiff("keep\nfoo (1.0)\nkeep\n", "keep\nfoo (1.1)\nkeep\n");
    expect(changes).toHaveLength(1);
    expect(changes[0].toA - changes[0].fromA).toBeLessThanOrEqual(1);
  });

  it("行の数が多く、変わった行が多いファイルでも行ごとに分かれる", () => {
    const line = (i: number, bump: boolean) => `  "pkg-${i}": "${bump ? 2 : 1}.${i}.0",\n`;
    const a = Array.from({ length: 20000 }, (_, i) => line(i, false)).join("");
    const b = Array.from({ length: 20000 }, (_, i) => line(i, i % 80 < 40)).join("");
    const changes = lineDiff(a, b);
    expect(apply(a, b, changes)).toBe(b);
    expect(changes.length).toBeGreaterThanOrEqual(250);
    for (const c of changes) expect(c.toA - c.fromA).toBeLessThan(2000);
  });

  it("行の種類が 1 文字で表せる数（約 6 万）を超えても行ごとに分かれる", () => {
    const a = Array.from({ length: 50000 }, (_, i) => `line ${i}\n`).join("");
    const b = Array.from({ length: 50000 }, (_, i) => (i % 2 ? `line ${i}\n` : `line ${i}!\n`)).join("");
    const changes = lineDiff(a, b);
    expect(apply(a, b, changes)).toBe(b);
    expect(changes).toHaveLength(25000);
  });

  it("同じ行が続く文書で、先頭と末尾だけが変わったら、その 2 行だけを変更にする", () => {
    const rows = Array.from({ length: 30000 }, () => "1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17\n").join("");
    const a = `head,1\n${rows}tail,1\n`;
    const b = `head,2\n${rows}tail,2\n`;
    const started = performance.now();
    const changes = lineDiff(a, b);
    // 普段は 0.1 秒もかからない。混んでいても落ちず、行の数の 2 乗の時間がかかる作り方になったら気づける上限にする
    expect(performance.now() - started).toBeLessThan(5000);
    expect(apply(a, b, changes)).toBe(b);
    expect(changes).toHaveLength(2);
  });

  it("同じ行がくり返し出る文書でも、変更を当てると B になる", () => {
    let seed = 1;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const words = ["end\n", "\n", "  x = 1\n", "  y = 2\n", "def f\n", "}\n"];
    for (let round = 0; round < 200; round++) {
      const a = Array.from({ length: random(40) }, () => words[random(words.length)]).join("");
      const lines = a.split(/(?<=\n)/).filter((l) => l !== "");
      const edited = lines.flatMap((l) => {
        const r = random(6);
        return r === 0 ? [] : r === 1 ? [l, words[random(words.length)]] : r === 2 ? ["z\n"] : [l];
      });
      const b = edited.join("");
      expect(apply(a, b, lineDiff(a, b))).toBe(b);
    }
  });

  it("編集の多い変更と離れた所の変更を、間の変わっていない行ごとまとめない", () => {
    const row = "1,2,3,4,5\n";
    const a = row.repeat(13000);
    const b = Array.from({ length: 1000 }, (_, i) => `new ${i}\n`).join("") + row.repeat(11999) + "last\n";
    const changes = lineDiff(a, b);
    expect(apply(a, b, changes)).toBe(b);
    // 同じ行が並ぶので、どの行を消したことにしても編集の数は同じ。間の行まで 1 つの塊にしないことだけを見る
    expect(changes).toHaveLength(2);
    for (const c of changes) expect(c.toA - c.fromA).toBeLessThanOrEqual(1001 * row.length);
  });
});
