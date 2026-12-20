import { describe, expect, it } from "vitest";
import { driveLetters, keepPicked } from "$lib/domain/paths";

const f = (name: string) => ({ name, dir: false });
const d = (name: string) => ({ name, dir: true });

describe("木の形の一覧で選んだ行", () => {
  it("読み直した一覧から、選んだ行かそこへ至るフォルダが消えたら外す", () => {
    expect(keepPicked("/r/a.txt", "/r", [f("a.txt"), d("docs")])).toBe("/r/a.txt");
    expect(keepPicked("/r/a.txt", "/r/", [f("b.txt")])).toBeNull();
    // 親のフォルダの名前を変えた: ルートの読み直しで途中のフォルダがない
    expect(keepPicked("/r/docs/b.txt", "/r", [f("a.txt"), d("docs2")])).toBeNull();
    expect(keepPicked("/r/docs/b.txt", "/r", [d("docs")])).toBe("/r/docs/b.txt");
    // 古いフォルダの読み直しが失敗した
    expect(keepPicked("/r/docs/b.txt", "/r/docs", null)).toBeNull();
    // ほかのディレクトリの読み直しでは変えない
    expect(keepPicked("/r/docs/b.txt", "/r/src", [f("x")])).toBe("/r/docs/b.txt");
    expect(keepPicked("/r/docsx/b.txt", "/r/docs", null)).toBe("/r/docsx/b.txt");
    expect(keepPicked(null, "/r", [])).toBeNull();
    // 途中のフォルダが同じ名前のファイルに置き換わった（子の一覧が先に届き、親の一覧が後から届いたとき）
    expect(keepPicked("/r/docs/b.txt", "/r/docs", [f("b.txt")])).toBe("/r/docs/b.txt");
    expect(keepPicked("/r/docs/b.txt", "/r", [f("docs")])).toBeNull();
    // 選んでいたのがフォルダそのものなら、ファイルに替わっても行は見えている
    expect(keepPicked("/r/docs", "/r", [f("docs")])).toBe("/r/docs");
  });
});

describe("貼れなかったパスのドライブ", () => {
  it("ドライブのパスだけからドライブを大文字で重ねずに取る", () => {
    expect(driveLetters(["G:\\マイドライブ\\a.xlsx", "g:/b.txt", "\\\\server\\share\\c", "D:\\x"])).toEqual([
      "G:",
      "D:",
    ]);
    expect(driveLetters(["\\\\wsl.localhost\\Debian\\x"])).toEqual([]);
  });
});
