import { describe, expect, it } from "vitest";
import {
  ATTENTION_COOLDOWN_MS,
  pendingAttentionCount,
  shouldNotifyTransition,
  windowTitle,
} from "./attention";

describe("pendingAttentionCount", () => {
  const tabs = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const statuses = { a: "needs-input", b: "running", c: "needs-input" } as const;

  it("視窗在背景時計算所有等待確認的分頁", () => {
    expect(pendingAttentionCount(tabs, statuses, "a", false)).toBe(2);
  });

  it("視窗在前景時排除正在看的分頁", () => {
    expect(pendingAttentionCount(tabs, statuses, "a", true)).toBe(1);
    expect(pendingAttentionCount(tabs, statuses, "b", true)).toBe(2);
  });

  it("已關閉的分頁不計入", () => {
    expect(pendingAttentionCount([{ id: "b" }], statuses, "b", false)).toBe(0);
  });
});

describe("windowTitle", () => {
  it("有待處理數時顯示數字前綴，沒有時維持 Argus", () => {
    expect(windowTitle(0)).toBe("Argus");
    expect(windowTitle(2)).toBe("(2) Argus");
  });
});

describe("shouldNotifyTransition", () => {
  it("視窗不在前景、剛進入 needs-input 且超過冷卻期才通知", () => {
    expect(shouldNotifyTransition("running", "needs-input", false, undefined, 1000)).toBe(true);
    // 視窗在前景不跳系統通知
    expect(shouldNotifyTransition("running", "needs-input", true, undefined, 1000)).toBe(false);
    // 原本就是 needs-input 不重複通知
    expect(shouldNotifyTransition("needs-input", "needs-input", false, undefined, 1000)).toBe(
      false,
    );
    // 轉成 done 不通知
    expect(shouldNotifyTransition("running", "done", false, undefined, 1000)).toBe(false);
    // 冷卻時間內不通知，超過後可再通知
    expect(shouldNotifyTransition("running", "needs-input", false, 1000, 1000 + 5000)).toBe(false);
    expect(
      shouldNotifyTransition("running", "needs-input", false, 1000, 1000 + ATTENTION_COOLDOWN_MS),
    ).toBe(true);
  });
});
