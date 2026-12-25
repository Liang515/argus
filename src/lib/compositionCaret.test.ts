import { describe, expect, it } from "vitest";
import { caretOffset, isMetaWhileComposing } from "./compositionCaret";

describe("caretOffset", () => {
  it("扣掉輸入框裡先前送出的文字，算出在組字文字裡的位置", () => {
    expect(caretOffset(5, 3, 4)).toBe(2);
    expect(caretOffset(3, 3, 4)).toBe(0);
    expect(caretOffset(7, 3, 4)).toBe(4);
  });

  it("位置還沒更新時不超出組字文字", () => {
    expect(caretOffset(0, 3, 4)).toBe(0);
    expect(caretOffset(9, 3, 4)).toBe(4);
  });
});

describe("isMetaWhileComposing", () => {
  const key = { type: "keydown", isComposing: true, key: "Meta", metaKey: true };

  it("組字中按 ⌘ 或 ⌘ 組合鍵要攔下，否則字會送出兩次", () => {
    expect(isMetaWhileComposing(key)).toBe(true);
    expect(isMetaWhileComposing({ ...key, key: "z" })).toBe(true);
  });

  it("沒在組字、放開按鍵、其他按鍵照常交給終端機", () => {
    expect(isMetaWhileComposing({ ...key, isComposing: false })).toBe(false);
    expect(isMetaWhileComposing({ ...key, type: "keyup" })).toBe(false);
    expect(isMetaWhileComposing({ ...key, key: "Enter", metaKey: false })).toBe(false);
  });
});
