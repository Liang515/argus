import { describe, expect, it } from "vitest";
import { handoffNext, isHandoffPrompt } from "./handoff";
import prompts from "./handoffPrompts.json";

describe("isHandoffPrompt", () => {
  it("認得 /handoff、交接與 handoff 開頭的訊息", () => {
    expect(isHandoffPrompt("/handoff")).toBe(true);
    expect(isHandoffPrompt("/handoff 暫停")).toBe(true);
    expect(isHandoffPrompt("交接")).toBe(true);
    expect(isHandoffPrompt("  交接：更新 HANDOFF.md")).toBe(true);
    expect(isHandoffPrompt("Handoff: update HANDOFF.md")).toBe(true);
    expect(isHandoffPrompt("hand off please")).toBe(true);
  });
  it("前面先回一句短的應答詞也算", () => {
    expect(isHandoffPrompt("ok 交接")).toBe(true);
    expect(isHandoffPrompt("OK，交接")).toBe(true);
    expect(isHandoffPrompt("好 交接")).toBe(true);
    expect(isHandoffPrompt("好，交接")).toBe(true);
    expect(isHandoffPrompt("好的交接")).toBe(true);
    expect(isHandoffPrompt("那交接吧")).toBe(true);
    expect(isHandoffPrompt("可以，交接")).toBe(true);
    expect(isHandoffPrompt("嗯 交接")).toBe(true);
    expect(isHandoffPrompt("沒問題 交接")).toBe(true);
    expect(isHandoffPrompt("ok /handoff")).toBe(true);
    expect(isHandoffPrompt("okay, handoff")).toBe(true);
  });
  it("前面有客氣話或「更新／寫」等動詞也算", () => {
    expect(isHandoffPrompt("更新 HANDOFF")).toBe(true);
    expect(isHandoffPrompt("幫我寫交接")).toBe(true);
    expect(isHandoffPrompt("ok 幫我寫交接")).toBe(true);
    expect(isHandoffPrompt("請交接")).toBe(true);
    expect(isHandoffPrompt("Update the HANDOFF")).toBe(true);
    expect(isHandoffPrompt("看一下 HANDOFF 的待辦")).toBe(false);
    expect(isHandoffPrompt("update handoffs")).toBe(false);
  });
  it("其他訊息不算", () => {
    expect(isHandoffPrompt("/handoffs")).toBe(false);
    expect(isHandoffPrompt("handoffs are great")).toBe(false);
    expect(isHandoffPrompt("修 bug")).toBe(false);
    expect(isHandoffPrompt("好像交接沒寫完")).toBe(false);
    expect(isHandoffPrompt("okhandoff")).toBe(false);
  });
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
