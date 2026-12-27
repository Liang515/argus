import { describe, expect, it } from "vitest";
import { applyActivity, EMPTY_ACTIVITY } from "./activity";
import type { HandoffPhase } from "./handoff";
import { advanceHandoff, beginHandoff, closeTabTurn, omitKey } from "./tabState";

describe("omitKey", () => {
  it("只拿掉指定的分頁，不改原物件", () => {
    const map = { a: 1, b: 2 };
    expect(omitKey(map, "a")).toEqual({ b: 2 });
    expect(map).toEqual({ a: 1, b: 2 });
  });
});

describe("closeTabTurn", () => {
  it("分頁沒有活動，或沒有要收尾的，回傳原物件", () => {
    const activities = { a: EMPTY_ACTIVITY };
    expect(closeTabTurn(activities, "b", 1)).toBe(activities);
    expect(closeTabTurn(activities, "a", 1)).toBe(activities);
  });

  it("只收掉那個分頁的這一輪", () => {
    const open = applyActivity(EMPTY_ACTIVITY, { k: "prompt", text: "hi" }, 1);
    const activities = { a: open, b: open };
    const next = closeTabTurn(activities, "a", 5);
    expect(next.a).not.toBe(open);
    expect(next.b).toBe(open);
  });
});

describe("交接流程", () => {
  it("送出交接 → 寫完等確認 → 又繼續對話就結束", () => {
    let state: Record<string, HandoffPhase> = beginHandoff({}, "a");
    expect(state).toEqual({ a: "writing" });
    expect(beginHandoff(state, "a")).toBe(state);
    expect(advanceHandoff(state, "a", "running")).toBe(state);
    state = advanceHandoff(state, "a", "done");
    expect(state).toEqual({ a: "confirm" });
    // 確認前再打一次交接會重新開始
    expect(beginHandoff(state, "a")).toEqual({ a: "writing" });
    expect(advanceHandoff(state, "a", "running")).toEqual({});
  });

  it("沒在交接的分頁不受影響，也不影響別的分頁", () => {
    const state: Record<string, HandoffPhase> = { a: "writing", b: "confirm" };
    expect(advanceHandoff(state, "c", "done")).toBe(state);
    expect(advanceHandoff(state, "a", "off")).toEqual({ b: "confirm" });
  });
});
