import { describe, expect, it } from "vitest";
import { answerConfirm, askChoiceText, askText, confirmRequest } from "$lib/state/confirm.svelte";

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

describe("選択肢と入力欄のついた確認", () => {
  it("選び直したものと書いた文字を返し、キャンセルなら null", async () => {
    const answer = askChoiceText(
      "頼む？",
      { label: "AI", options: ["a", "b"], initial: "a" },
      { label: "参考", initial: "前の", placeholder: "例" },
    );
    const request = confirmRequest()!;
    expect(request.inputLabel).toBe("参考");
    expect(request.multiline).toBe(true);
    request.choices!.value = "b";
    request.input = "docs/x.md";
    answerConfirm(true);
    expect(await answer).toEqual({ choice: "b", text: "docs/x.md" });

    const cancelled = askChoiceText(
      "頼む？",
      { label: "AI", options: ["a"], initial: "a" },
      { label: "参考", initial: "" },
    );
    answerConfirm(false);
    expect(await cancelled).toBeNull();
  });
});
