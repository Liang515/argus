import { describe, expect, it } from "vitest";
import { handoffNext, isHandoffPrompt } from "./handoff";
import prompts from "./handoffPrompts.json";

describe("isHandoffPrompt", () => {
  it("與 Rust 端（handoff.rs）共用的案例一致", () => {
    for (const text of prompts.match) expect(isHandoffPrompt(text), text).toBe(true);
    for (const text of prompts.noMatch) expect(isHandoffPrompt(text), text).toBe(false);
  });
});

describe("handoffNext", () => {
  it("寫完（回到完成或待命）才進入等確認，等權限確認時繼續等", () => {
    expect(handoffNext("writing", "running")).toBe("writing");
    expect(handoffNext("writing", "needs-input")).toBe("writing");
    expect(handoffNext("writing", "done")).toBe("confirm");
    expect(handoffNext("writing", "idle")).toBe("confirm");
  });

  it("等確認時使用者又繼續對話，或 agent 關掉，就結束流程", () => {
    expect(handoffNext("confirm", "done")).toBe("confirm");
    expect(handoffNext("confirm", "running")).toBeNull();
    expect(handoffNext("confirm", "needs-input")).toBeNull();
    expect(handoffNext("confirm", "off")).toBeNull();
    expect(handoffNext("writing", "off")).toBeNull();
  });
});
