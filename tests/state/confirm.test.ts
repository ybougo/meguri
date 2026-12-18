import { describe, expect, it } from "vitest";
import { answerConfirm, askText, confirmRequest } from "$lib/state/confirm.svelte";

describe("入力欄つきの確認", () => {
  it("複数行の入力欄では、改行を含めた文字を返す", async () => {
    const answer = askText("指示", "一行目", { multiline: true });
    const request = confirmRequest()!;
    expect(request.multiline).toBe(true);
    request.input = "一行目\n二行目";
    answerConfirm(true);
    expect(await answer).toBe("一行目\n二行目");
  });

  it("ふつうは 1 行の入力欄で、キャンセルなら null", async () => {
    const answer = askText("名前", "a");
    expect(confirmRequest()?.multiline).toBe(false);
    answerConfirm(false);
    expect(await answer).toBeNull();
  });
});
