import { describe, expect, it } from "vitest";
import { t } from "./i18n";
import {
  backgroundLabel,
  backgroundSessionId,
  claudeStatusAfterKey,
  codexStatusAfterInput,
  isCodexPromptAnswer,
  isInterruptKey,
  isPromptAnswer,
  keepsBackground,
  looksLikeAgyInterrupted,
  looksLikeAgyPermissionPrompt,
  looksLikeAgyReady,
  looksLikePermissionPrompt,
  parseArgusOsc,
  parseCodexState,
  statusLabel,
  stripAnsi,
} from "./status";

describe("parseArgusOsc", () => {
  it("解析 hook 送來的狀態", () => {
    expect(parseArgusOsc("argus;running")).toEqual({ status: "running", agent: "claude" });
    expect(parseArgusOsc("argus;needs-input")).toEqual({
      status: "needs-input",
      agent: "claude",
    });
    expect(parseArgusOsc("argus;done;agy")).toEqual({ status: "done", agent: "agy" });
    expect(parseArgusOsc("argus;idle;unknown")).toEqual({ status: "idle", agent: "claude" });
  });
  it("忽略其他程式或未知狀態", () => {
    expect(parseArgusOsc("other;running")).toBeNull();
    expect(parseArgusOsc("argus;exploded")).toBeNull();
    expect(parseArgusOsc("")).toBeNull();
  });
});

describe("statusLabel", () => {
  it("顯示 agent 名稱與狀態", () => {
    // 介面語言跟著系統，所以用目前語言的文字比對
    expect(statusLabel("running", "agy")).toBe(`Antigravity ${t("status.running")}`);
    expect(statusLabel("needs-input", "claude")).toBe(`Claude ${t("status.needsInput")}`);
    expect(statusLabel("off", "claude")).toBe("");
  });
});

describe("stripAnsi", () => {
  it("游標移動換成空白，保留可讀文字", () => {
    expect(stripAnsi("\x1b[1mDo\x1b[1Cyou\x1b[0m want\x1b]0;title\x07").trim()).toBe("Do you want");
  });
});

describe("looksLikePermissionPrompt", () => {
  it("辨識 Claude Code 權限確認", () => {
    const raw = "\x1b[1mDo you want to\x1b[1Cproceed?\x1b[0m\r\n\x1b[36m❯ 1. Yes\x1b[0m";
    expect(looksLikePermissionPrompt(stripAnsi(raw))).toBe(true);
    expect(looksLikePermissionPrompt("Overwrite file? [y/N]")).toBe(true);
  });
  it("辨識 agy 第一次進資料夾時的信任確認", () => {
    expect(looksLikePermissionPrompt("Do you trust the contents of this project?")).toBe(true);
  });
  it("一般輸出不誤判", () => {
    expect(looksLikePermissionPrompt("npm install finished, 0 vulnerabilities")).toBe(false);
  });
});

describe("looksLikeAgyPermissionPrompt", () => {
  // 實際擷取自 agy 1.5.25（--mode accept-edits 跑 echo）的確認畫面
  const prompt =
    "\x1b[1mRequesting permission for:\x1b[m\r\n   \x1b[2mecho argus-probe\x1b[m\r\n" +
    "Run this command?\r\n\x1b[94m> 1. Yes, run command\x1b[m\r\n  4. No, cancel\r\n" +
    "  \x1b[94;1m↑/↓\x1b[90;22m Navigate · \x1b[94;1mtab\x1b[90;22m Amend\x1b[m";
  it("辨識 agy 執行指令的確認畫面", () => {
    expect(looksLikeAgyPermissionPrompt(stripAnsi(prompt))).toBe(true);
  });
  it("只有標題、還沒畫出選單時不算（選單可能在下一批輸出）", () => {
    expect(looksLikeAgyPermissionPrompt("Requesting permission for: echo hi")).toBe(false);
  });
  it("一般輸出、模型回覆不誤判", () => {
    expect(looksLikeAgyPermissionPrompt("● Ran (echo argus-probe) (ctrl+o to expand)")).toBe(false);
    expect(looksLikeAgyPermissionPrompt("↑/↓ Navigate · enter Confirm")).toBe(false);
  });
});

describe("looksLikeAgyInterrupted", () => {
  it("辨識 agy 被中斷的訊息（擷取自 agy 1.6.4）", () => {
    const raw = "\x1b[2m  ⎿  \x1b[mInterrupted · What should Antigravity CLI do instead?\r\n";
    expect(looksLikeAgyInterrupted(stripAnsi(raw))).toBe(true);
  });
  it("回覆裡提到 Interrupted 不算", () => {
    expect(looksLikeAgyInterrupted("The build was Interrupted · retry")).toBe(false);
  });
});

describe("isInterruptKey", () => {
  it("只有 Esc 和 Ctrl+C，方向鍵不算", () => {
    expect(["\x1b", "\x03"].every(isInterruptKey)).toBe(true);
    expect(["\x1b[A", "\r", "c"].some(isInterruptKey)).toBe(false);
  });
});

describe("isPromptAnswer", () => {
  it("Enter、數字選項、Esc 算回答", () => {
    expect(isPromptAnswer("\r")).toBe(true);
    expect(isPromptAnswer("2")).toBe(true);
    expect(isPromptAnswer("\x1b")).toBe(true);
  });
  it("上下鍵移動選項、Tab 修改指令不算", () => {
    expect(isPromptAnswer("\x1b[A")).toBe(false);
    expect(isPromptAnswer("\t")).toBe(false);
    expect(isPromptAnswer("a")).toBe(false);
  });
});

describe("claudeStatusAfterKey", () => {
  it("回答確認後馬上回到執行中，不必等指令跑完", () => {
    expect(claudeStatusAfterKey("\r")).toBe("running");
    expect(claudeStatusAfterKey("1")).toBe("running");
  });
  it("Esc 中斷這一輪，回到待命", () => {
    expect(claudeStatusAfterKey("\x1b")).toBe("idle");
  });
  it("移動選項或打字還沒回答，維持紅燈", () => {
    expect(claudeStatusAfterKey("\x1b[B")).toBeNull();
    expect(claudeStatusAfterKey("\t")).toBeNull();
    expect(claudeStatusAfterKey("a")).toBeNull();
  });
});

describe("isCodexPromptAnswer", () => {
  it("除了 Enter／數字／Esc，也把 y/n 視為回應，方向鍵與 Tab 不算", () => {
    expect(isCodexPromptAnswer("y")).toBe(true);
    expect(isCodexPromptAnswer("N")).toBe(true);
    expect(isCodexPromptAnswer("\r")).toBe(true);
    expect(isCodexPromptAnswer("\x1b")).toBe(true);
    expect(isCodexPromptAnswer("\x1b[B")).toBe(false);
    expect(isCodexPromptAnswer("\t")).toBe(false);
  });
});

describe("backgroundLabel", () => {
  it("輪到使用者、背景還有工作時列出在跑什麼", () => {
    expect(backgroundLabel("done", ["Wait for CI", "npm run dev"])).toBe(
      t("status.background", { tasks: "Wait for CI\nnpm run dev" }),
    );
    expect(backgroundLabel("idle", ["npm run dev"])).not.toBeNull();
  });

  it("沒有背景工作，或主燈已經是黃／紅／無時不顯示", () => {
    expect(backgroundLabel("done", [])).toBeNull();
    expect(backgroundLabel("done", undefined)).toBeNull();
    for (const status of ["running", "needs-input", "off"] as const) {
      expect(backgroundLabel(status, ["npm run dev"])).toBeNull();
    }
  });
});

describe("keepsBackground", () => {
  it("Claude 還在就留著，等下一輪結束再更新", () => {
    for (const status of ["idle", "running", "needs-input", "done"] as const) {
      expect(keepsBackground(status, "claude")).toBe(true);
    }
  });

  it("agent 離開或換成別的 agent 就清掉，不會顯示 Claude 留下的工作", () => {
    expect(keepsBackground("off", "claude")).toBe(false);
    expect(keepsBackground("idle", "codex")).toBe(false);
    expect(keepsBackground("idle", "agy")).toBe(false);
  });

  it("agy 的子代理還在跑時，回答完它的確認後小黃點要還在", () => {
    for (const status of ["running", "needs-input", "done"] as const) {
      expect(keepsBackground(status, "agy")).toBe(true);
    }
    expect(keepsBackground("off", "agy")).toBe(false);
  });
});

describe("parseCodexState", () => {
  it("對應 Codex 0.180 實際送出的狀態", () => {
    expect(parseCodexState("state=idle:app=codex")).toBe("idle");
    expect(parseCodexState("state=working:app=codex")).toBe("running");
    expect(parseCodexState("state=blocked:app=codex:kind=permission")).toBe("needs-input");
    expect(parseCodexState("state=done:app=codex")).toBe("done");
    expect(parseCodexState("state=clear")).toBe("off");
  });

  it("忽略別的程式與不認得的內容", () => {
    expect(parseCodexState("state=working:app=other")).toBeNull();
    expect(parseCodexState("state=working")).toBeNull();
    expect(parseCodexState("state=toString:app=codex")).toBeNull();
    expect(parseCodexState("")).toBeNull();
  });
});

describe("Codex 確認畫面（舊版備援）", () => {
  it("認得 Codex 的問句", () => {
    expect(looksLikePermissionPrompt("Would you like to run the following command?")).toBe(true);
    expect(looksLikePermissionPrompt("Would you like to make the following edits?")).toBe(true);
    expect(looksLikePermissionPrompt("Would you like to know more?")).toBe(false);
  });
});

describe("codexStatusAfterInput", () => {
  it("switches a completed Codex turn back to running when a prompt is submitted", () => {
    expect(codexStatusAfterInput("done", "\r")).toBe("running");
    expect(codexStatusAfterInput("done", "review this\r")).toBe("running");
  });

  it("keeps the current status until Enter is submitted", () => {
    expect(codexStatusAfterInput("done", "review this")).toBeNull();
    expect(codexStatusAfterInput("running", "\r")).toBeNull();
  });

  it("貼上多行文字還沒送出，不算提交", () => {
    expect(codexStatusAfterInput("done", "\x1b[200~第一行\r第二行\x1b[201~")).toBeNull();
  });
});

describe("backgroundSessionId", () => {
  it("從 claude --resume 的拒絕訊息取出對話代碼", () => {
    const msg =
      '"Agy 和 Claude 的切換功能" is running in the background (ad697cee).\n\nRun claude attach ad697cee to open it';
    expect(backgroundSessionId(msg)).toBe("ad697cee");
  });
  it("只出現其中一段、或兩段代碼不同，都不算", () => {
    expect(backgroundSessionId('"x" is running in the background (ad697cee).')).toBeNull();
    expect(
      backgroundSessionId(
        '"x" is running in the background (ad697cee).\nRun claude attach 12345678 to open it',
      ),
    ).toBeNull();
  });
  it("代碼不是十六進位就不理會，避免把輸出當成指令", () => {
    expect(backgroundSessionId("is running in the background (x; rm -rf ~)")).toBeNull();
    expect(backgroundSessionId("nothing here")).toBeNull();
  });
});

describe("looksLikeAgyReady", () => {
  // 實際擷取自 agy 啟動後的輸入畫面（已登入、尚未對話）
  const ready =
    "\x1b[90m────────\x1b[m\r\n Gemini 4 Neon (High) \x1b[90m│\x1b[m ctx \x1b[90m░░░░░░░░░░\x1b[m 0.0% (0k/1049k)" +
    "\x1b[13;1H\x1b[94m>\x1b[m Auto mode: edits & safe commands auto-approved (shift+tab to cycle)";
  it("辨識 agy 的輸入畫面", () => {
    expect(looksLikeAgyReady(stripAnsi(ready))).toBe(true);
  });
  it("寬視窗下夾著整排分隔線也能辨識", () => {
    const rule = "─".repeat(220);
    const wide = `Gemini 4 Neon (High) │ ctx ░░░░░░░░░░ 0.0% (0k/1049k)\n${rule}\n>\n${rule}\nAuto mode (shift+tab to cycle)`;
    expect(looksLikeAgyReady(stripAnsi(wide))).toBe(true);
  });
  it("窄視窗下狀態列縮短且提示截斷時也能辨識", () => {
    const narrowAuto =
      "Gemini 4 Neon ctx 0.0% 0k\n────────────\n>\n────────────\nAuto mode: edits & safe commands auto-approv...";
    const narrowPlan = "ctx 12.5% 131k\n────\nPlan mode: research & plan onl...";
    const narrowCompact = "ctx 420k/1M\n────\nAccept-edits mode: file edits auto-appr...";
    expect(looksLikeAgyReady(stripAnsi(narrowAuto))).toBe(true);
    expect(looksLikeAgyReady(stripAnsi(narrowPlan))).toBe(true);
    expect(looksLikeAgyReady(stripAnsi(narrowCompact))).toBe(true);
  });
  it("兩段相隔過遠或只有其中一段時不算", () => {
    const far = `ctx 0.0% 0k ${"x".repeat(1200)} Auto mode: edits`;
    expect(looksLikeAgyReady(far)).toBe(false);
    expect(looksLikeAgyReady("Auto mode: edits & safe commands")).toBe(false);
    expect(looksLikeAgyReady("ctx 0.0% 0k")).toBe(false);
  });
  it("還在登入、信任資料夾確認時不算", () => {
    expect(
      looksLikeAgyReady(
        "You are currently not signed in. ⣷ Signing in... Gemini 4 Neon (High) │ ctx ░░░░░░░░░░ 0.0% Do you trust the contents of this project?",
      ),
    ).toBe(false);
  });
  it("Claude 的輸入框不誤判", () => {
    expect(looksLikeAgyReady("⏵⏵ accept edits on (shift+tab to cycle)")).toBe(false);
  });
});
