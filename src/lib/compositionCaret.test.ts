import { describe, expect, it } from "vitest";
import {
  caretOffset,
  inputMargins,
  isMetaWhileComposing,
  layoutCells,
  rowsToPushUp,
} from "./compositionCaret";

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

describe("inputMargins", () => {
  /** 由上到下的畫面，游標在最後一行 */
  const margins = (...lines: string[]) => inputMargins((above) => lines[lines.length - 1 - above]);
  const none = { indent: 0, reserve: 0 };

  it("認得各家 agent 的輸入框，游標在第二行以後也往上找", () => {
    expect(margins("────", "❯\u00a0你好")).toEqual({ indent: 2, reserve: 2 });
    expect(margins("────", "❯\u00a0第一行", "", "  第三行")).toEqual({ indent: 2, reserve: 2 });
    expect(margins("› 第一行", "  第二行")).toEqual({ indent: 2, reserve: 1 });
    expect(margins("> 你好")).toEqual({ indent: 2, reserve: 1 });
  });

  it("第一行捲出輸入框時看上框線", () => {
    expect(margins("回答", "────", "  很長的輸入")).toEqual({ indent: 2, reserve: 2 });
  });

  it("一般 shell 從最左邊接著排", () => {
    expect(margins("❯ echo")).toEqual(none);
    expect(margins("────", "user@mac ~ % echo")).toEqual(none);
    expect(margins("")).toEqual(none);
  });
});

describe("layoutCells", () => {
  const wide = (count: number) => Array<number>(count).fill(2);

  it("和 Claude 實際的換行位置一致：65 欄放 30 個字、66 欄放 31 個字", () => {
    const claude = { indent: 2, reserve: 2 };
    for (const [cols, perRow] of [
      [65, 30],
      [66, 31],
    ]) {
      const cells = layoutCells(wide(70), 2, cols, claude);
      expect(cells[perRow - 1].row).toBe(0);
      expect(cells[perRow]).toEqual({ row: 1, col: 2 });
      expect(cells[perRow * 2]).toEqual({ row: 2, col: 2 });
    }
  });

  it("游標已經在行尾時第一個字就換行", () => {
    expect(layoutCells([2], 62, 65, { indent: 2, reserve: 2 })).toEqual([{ row: 1, col: 2 }]);
  });

  it("極窄時不會無限換行", () => {
    const cells = layoutCells(wide(3), 2, 3, { indent: 2, reserve: 2 });
    expect(cells.map((c) => c.row)).toEqual([1, 2, 3]);
  });
});

describe("rowsToPushUp", () => {
  it("底下有空白行就先用，不夠才往上移", () => {
    expect(rowsToPushUp(5, 1, 10)).toBe(0);
    expect(rowsToPushUp(8, 1, 10)).toBe(0);
    expect(rowsToPushUp(8, 2, 10)).toBe(1);
  });

  it("內容已經到底部時，多幾行就移幾行", () => {
    expect(rowsToPushUp(9, 2, 10)).toBe(2);
    expect(rowsToPushUp(9, 0, 10)).toBe(0);
  });
});
