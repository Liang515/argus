import { describe, expect, it } from "vitest";
import type { AgentId } from "./agents";
import {
  addReviewMark,
  currentReviewTarget,
  excludeSourceTab,
  existingTabReviewAction,
  isSameAgentAsReply,
  orderReviewTargetsForReply,
  PENDING_REVIEW_TTL_MS,
  pendingReviewStep,
  ReviewBlockedError,
  rankReviewTargets,
  reviewErrorText,
  reviewLaunchAgents,
  reviewLaunchAgentsForReply,
  reviewLaunchCommand,
  reviewMarkText,
  reviewMenuTabs,
  reviewPrompt,
  reviewSourceExcerpt,
  reviewTime,
} from "./review";
import type { ClaudeStatus } from "./status";
import type { Tab } from "./tabs";

const tab = (id: string, path: string, agent?: string): Tab => ({ id, path, agent });

describe("rankReviewTargets", () => {
  it("排除自己與其他專案，off 排在後面，其餘維持分頁列順序", () => {
    const current = tab("t2", "/repo/argus");
    const tabs = [
      tab("t1", "/repo/other"),
      tab("t2", "/repo/argus"),
      tab("t3", "/repo/argus"),
      tab("t4", "/repo/argus"),
      tab("t5", "/repo/other2"),
    ];
    const labels = { t1: "other", t2: "argus", t3: "argus ②", t4: "argus ③", t5: "other2" };
    const statuses = {
      t1: "done",
      t2: "done",
      t3: "off",
      t4: "idle",
      t5: "running",
    } as const;
    const runningAgents = { t1: "claude", t4: "agy", t5: "codex" } as const;

    const ranked = rankReviewTargets(tabs, current, labels, statuses, runningAgents, [
      "claude",
      "agy",
    ]);
    expect(ranked.map((r) => r.tab.id)).toEqual(["t4", "t3"]);
    expect(ranked[0]).toMatchObject({
      label: "argus ③",
      disabled: false,
      agent: "agy",
    });
    expect(ranked[1]).toMatchObject({
      label: "argus ②",
      offline: true,
      disabled: false,
      status: "off",
      agent: "claude",
    });
  });

  it("Windows 路徑判斷同專案時忽略大小寫與斜線方向", () => {
    const current = tab("a", "C:\\Work\\Argus\\");
    const other = tab("b", "c:/work/argus");
    const ranked = rankReviewTargets(
      [current, other],
      current,
      { a: "Argus", b: "Argus ②" },
      { a: "done", b: "idle" },
      { b: "claude" },
      ["claude"],
    );
    expect(ranked).toHaveLength(1);
    expect(ranked[0].tab.id).toBe("b");
  });
});

describe("rankReviewTargets：沒有原分頁時", () => {
  it("只列同專案的分頁", () => {
    const current = tab("a", "/repo/argus");
    const ranked = rankReviewTargets(
      [current, tab("b", "/repo/other"), tab("c", "/repo/argus/")],
      current,
      {},
      { b: "idle", c: "idle" },
      { b: "claude", c: "claude" },
      ["claude"],
    );
    expect(ranked.map((r) => r.tab.id)).toEqual(["c"]);
  });
});

describe("rankReviewTargets：沒有 agent 在跑的分頁", () => {
  const current = tab("a", "/repo");
  const statuses = { a: "idle" } as const;

  it("標成分頁的預設 agent，點了會先啟動它", () => {
    const ranked = rankReviewTargets(
      [current, tab("b", "/repo", "agy")],
      current,
      {},
      statuses,
      { b: "claude" },
      ["claude", "agy"],
    );
    expect(ranked[0]).toMatchObject({ offline: true, disabled: false, agent: "agy" });
  });

  it("預設 agent 是 Codex 時允許用初始提示詞啟動審查", () => {
    const ranked = rankReviewTargets(
      [current, tab("b", "/repo", "codex")],
      current,
      {},
      statuses,
      {},
      ["claude", "codex"],
    );
    expect(ranked[0]).toMatchObject({ offline: true, disabled: false, agent: "codex" });
  });

  it("預設 agent 沒安裝時改用第一個有安裝的", () => {
    const ranked = rankReviewTargets(
      [current, tab("b", "/repo", "agy")],
      current,
      {},
      statuses,
      {},
      ["claude"],
    );
    expect(ranked[0]).toMatchObject({ disabled: false, agent: "claude" });
  });
});

describe("currentReviewTarget", () => {
  it("目前分頁有 agent 在跑時，標成正在跑的 agent", () => {
    const current = tab("a", "/repo", "claude");
    expect(
      currentReviewTarget(current, { a: "Argus" }, { a: "idle" }, { a: "codex" }, ["claude"]),
    ).toMatchObject({ label: "Argus", offline: false, disabled: false, agent: "codex" });
  });

  it("目前分頁沒有 agent 在跑時，點了會先啟動它的預設 agent", () => {
    const current = tab("a", "/repo", "agy");
    expect(currentReviewTarget(current, {}, {}, {}, ["claude", "agy"])).toMatchObject({
      label: "/repo",
      offline: true,
      disabled: false,
      agent: "agy",
    });
  });
});

describe("reviewLaunchAgents", () => {
  it("列出有安裝且可啟動審查的 agent，維持安裝清單順序", () => {
    expect(reviewLaunchAgents(["claude", "agy", "codex"])).toEqual(["claude", "agy", "codex"]);
    expect(reviewLaunchAgents(["agy", "codex"])).toEqual(["agy", "codex"]);
    expect(reviewLaunchAgents(["codex"])).toEqual(["codex"]);
  });
});

describe("reviewLaunchAgentsForReply", () => {
  it("開新分頁三種都列，只把回覆來源 agent 排到最後", () => {
    expect(reviewLaunchAgentsForReply(["claude", "agy", "codex"], "codex")).toEqual([
      "claude",
      "agy",
      "codex",
    ]);
    expect(reviewLaunchAgentsForReply(["claude", "agy", "codex"], "claude")).toEqual([
      "agy",
      "codex",
      "claude",
    ]);
    expect(reviewLaunchAgentsForReply(["claude", "agy", "codex"], "agy")).toEqual([
      "claude",
      "codex",
      "agy",
    ]);
  });

  it("只安裝同一個 agent 或來源不明時保留原本清單", () => {
    expect(reviewLaunchAgentsForReply(["codex"], "codex")).toEqual(["codex"]);
    expect(reviewLaunchAgentsForReply(["claude", "codex"], "custom")).toEqual(["claude", "codex"]);
  });
});

describe("orderReviewTargetsForReply", () => {
  it("在線與 off 各自群組內，把不同於回覆來源的 agent 排前面", () => {
    const current = tab("c", "/repo");
    const tabs = [
      current,
      tab("t1", "/repo", "codex"),
      tab("t2", "/repo", "agy"),
      tab("t3", "/repo", "codex"),
      tab("t4", "/repo", "claude"),
    ];
    const ranked = rankReviewTargets(
      tabs,
      current,
      {},
      { c: "done", t1: "done", t2: "idle", t3: "off", t4: "off" },
      { t1: "codex", t2: "agy" },
      ["claude", "agy", "codex"],
    );
    expect(ranked.map((r) => r.tab.id)).toEqual(["t1", "t2", "t3", "t4"]);

    const forCodexReply = orderReviewTargetsForReply(ranked, "codex");
    expect(forCodexReply.map((r) => r.tab.id)).toEqual(["t2", "t1", "t4", "t3"]);
  });
});

describe("reviewMenuTabs", () => {
  const target = (id: string, agent: AgentId, status: ClaudeStatus = "idle") =>
    currentReviewTarget(tab(id, "/repo", agent), {}, { [id]: status }, { [id]: agent }, [
      "claude",
      "agy",
    ]);

  it("目前分頁不論 agent 是否和回覆相同，都固定列第一", () => {
    const current = target("c", "claude");
    const others = [target("t1", "claude"), target("t2", "agy")];
    for (const replyAgent of ["agy", "claude", undefined]) {
      expect(reviewMenuTabs(others, current, "src", replyAgent).current?.tab.id).toBe("c");
    }
  });

  it("其他分頁排除原分頁，並把不同於回覆來源的 agent 排前面", () => {
    const others = [target("src", "agy"), target("t1", "claude"), target("t2", "agy")];
    const menu = reviewMenuTabs(others, target("c", "agy"), "src", "claude");
    expect(menu.others.map((x) => x.tab.id)).toEqual(["t2", "t1"]);
  });

  it("目前分頁就是寫這則回覆的分頁時不列出", () => {
    const menu = reviewMenuTabs([target("t1", "agy")], target("c", "claude"), "c", "claude");
    expect(menu.current).toBeUndefined();
    expect(menu.others.map((x) => x.tab.id)).toEqual(["t1"]);
  });

  it("沒有目前分頁時只回傳其他分頁", () => {
    expect(reviewMenuTabs([target("t1", "agy")], undefined, undefined, "claude").current).toBe(
      undefined,
    );
  });
});

describe("excludeSourceTab", () => {
  const targets = [{ tab: tab("t1", "/repo") }, { tab: tab("t2", "/repo") }];

  it("移除寫這則回覆的原分頁，其餘維持順序", () => {
    expect(excludeSourceTab(targets, "t1").map((x) => x.tab.id)).toEqual(["t2"]);
  });

  it("原分頁是目前分頁時，單一目標也會被排除", () => {
    expect(excludeSourceTab([{ tab: tab("t2", "/repo") }], "t2")).toEqual([]);
  });

  it("舊版回覆沒有分頁 id、或原分頁已關閉時全部保留", () => {
    expect(excludeSourceTab(targets, undefined)).toBe(targets);
    expect(excludeSourceTab(targets, "gone").map((x) => x.tab.id)).toEqual(["t1", "t2"]);
  });
});

describe("isSameAgentAsReply", () => {
  it("只有已知且相同的 agent 才標成同 AI", () => {
    expect(isSameAgentAsReply("claude", "claude")).toBe(true);
    expect(isSameAgentAsReply("codex", "claude")).toBe(false);
    expect(isSameAgentAsReply("claude", undefined)).toBe(false);
    expect(isSameAgentAsReply("claude", "unknown")).toBe(false);
  });
});

describe("reviewLaunchCommand", () => {
  it("Claude 與 Antigravity 維持原本啟動指令", () => {
    expect(reviewLaunchCommand("claude", "/tmp/r.md", false)).toBe("claude");
    expect(reviewLaunchCommand("agy", "C:\\tmp\\r.md", true)).toBe("agy");
  });

  it("Codex 在 macOS 用單引號包住提示詞並正確跳脫單引號", () => {
    const cmd = reviewLaunchCommand("codex", "/tmp/o'neil dir/review-1.md", false);
    expect(cmd.startsWith("codex '")).toBe(true);
    expect(cmd.endsWith("'")).toBe(true);
    expect(cmd).toContain(`"/tmp/o'\\''neil dir/review-1.md"`);
  });

  it("Codex 在 Windows 用 PowerShell 單引號且不內嵌雙引號", () => {
    const cmd = reviewLaunchCommand(
      "codex",
      "C:\\Users\\Alice Smith\\Temp\\o'neil\\review-1.md",
      true,
    );
    expect(cmd.startsWith("codex '")).toBe(true);
    expect(cmd.endsWith("'")).toBe(true);
    expect(cmd).not.toContain('"');
    expect(cmd).toContain("C:\\Users\\Alice Smith\\Temp\\o''neil\\review-1.md");
  });
});

describe("pendingReviewStep", () => {
  const pending = {
    replyId: "r1",
    prompt: "p",
    agent: "agy" as const,
    expiresAt: 1000 + PENDING_REVIEW_TTL_MS,
  };

  it("啟動中（燈號 off 或執行中）先等，目標 agent 亮待命燈才填入", () => {
    expect(pendingReviewStep(pending, "off", "claude", 1000)).toBe("wait");
    expect(pendingReviewStep(pending, "running", "agy", 1000)).toBe("wait");
    expect(pendingReviewStep(pending, "idle", "claude", 1000)).toBe("wait");
    expect(pendingReviewStep(pending, "idle", "agy", 1000)).toBe("fill");
  });

  it("超過期限就放棄，不在之後突然填入", () => {
    expect(pendingReviewStep(pending, "idle", "agy", 1001 + PENDING_REVIEW_TTL_MS)).toBe("drop");
  });
});

describe("reviewPrompt", () => {
  it("產生單行指令且不含換行，避免誤送出", () => {
    const p1 = reviewPrompt("/var/folders/x/argus-review/review-1.md");
    expect(p1).toContain("/var/folders/x/argus-review/review-1.md");
    expect(p1).not.toMatch(/[\r\n]/);

    const p2 = reviewPrompt("C:\\Users\\Alice Smith\\Temp\\review-1.md");
    expect(p2).toContain('"C:\\Users\\Alice Smith\\Temp\\review-1.md"');
    expect(p2).not.toMatch(/[\r\n]/);
  });
});

describe("送審指令的出處", () => {
  const source = (text: string) => ({ agent: "claude", at: Date.now(), text });

  it("帶上 agent、時間與開頭摘錄，路徑仍完整", () => {
    const at = new Date();
    const prompt = reviewPrompt("/tmp/review-1.md", { ...source("## 結論\n先修登入"), at: +at });
    expect(prompt).toContain("Claude");
    expect(prompt).toContain(reviewTime(+at, +at));
    expect(prompt).toContain("結論 先修登入");
    expect(prompt).toContain("/tmp/review-1.md");
    expect(prompt).not.toMatch(/[\r\n]/);
  });

  it("摘錄去掉各種引號與控制字元，並限制長度", () => {
    expect(reviewSourceExcerpt("it’s \"a\" ‘b’ “c” 'd' \u001b[31m\te\u0003")).toBe(
      "its a b c d [31m e",
    );
    expect(reviewSourceExcerpt("字".repeat(100))).toBe(`${"字".repeat(24)}…`);
  });

  it("回覆裡的彎引號不會讓文字跳出 PowerShell 的單引號字串", () => {
    const cmd = reviewLaunchCommand("codex", "C:\\t\\r.md", true, source("’; calc; ‘ \" '; calc"));
    expect(cmd.slice("codex '".length, -1)).not.toMatch(/["'\u2018-\u201f]/);
  });

  it("Windows 啟動 Codex 時，摘錄不含 cmd.exe 會解讀的符號", () => {
    const cmd = reviewLaunchCommand(
      "codex",
      "C:\\t\\r.md",
      true,
      source("A&calc&B|c<d>e^f%PATH%!x!"),
    );
    expect(cmd).toContain("A calc B c d e f PATH x");
    expect(cmd).not.toMatch(/[&|<>^%!]/);
  });

  it("摘錄裡的 {path} 與 $& 照原樣保留", () => {
    const prompt = reviewPrompt("/tmp/r.md", source("{path} $& {time}"));
    expect(prompt).toContain("{path} $& {time}");
    expect(prompt.endsWith("/tmp/r.md")).toBe(true);
  });
});

describe("已送審標記", () => {
  const now = new Date(2026, 11, 27, 22, 18).getTime();
  const mark = { tabId: "t2", agent: "agy" as AgentId, at: now };

  it("最近一次排在最前面，不影響其他回覆", () => {
    const later = { ...mark, tabId: "t3" };
    const marks = addReviewMark(addReviewMark({ x: [mark] }, "r", mark), "r", later);
    expect(marks).toEqual({ x: [mark], r: [later, mark] });
  });

  it("用分頁目前的名稱；分頁關掉後不會指到別的分頁", () => {
    expect(reviewMarkText(mark, { t2: "argus ③" }, now)).toContain("argus ③");
    const closed = reviewMarkText(mark, { t1: "argus" }, now);
    expect(closed).not.toContain("argus");
    expect(closed).toContain("22:18");
  });

  it("不是今天就加上日期", () => {
    expect(reviewTime(now, now)).toBe("22:18");
    expect(reviewTime(now, now + 24 * 3600 * 1000)).toBe("12/27 22:18");
  });
});

describe("reviewErrorText", () => {
  const failed = (err: unknown) => `暫存檔失敗：${String(err)}`;

  it("shows only the reason when the review is blocked", () => {
    expect(reviewErrorText(new ReviewBlockedError("分頁正忙"), failed)).toBe("分頁正忙");
  });

  it("keeps the temp-file wording for other errors", () => {
    expect(reviewErrorText("disk full", failed)).toBe("暫存檔失敗：disk full");
  });
});

describe("existingTabReviewAction", () => {
  it("燈號已亮時直接貼入草稿", () => {
    expect(existingTabReviewAction("idle", true, null)).toBe("paste");
    expect(existingTabReviewAction("done", true, null)).toBe("paste");
  });

  it("燈號 off 且 shell 閒置時啟動預設 agent", () => {
    expect(existingTabReviewAction("off", false, null)).toBe("launch");
  });

  it("燈號 off 且前景忙碌時，辨識為已知 agent 才放行貼入，其他程式則擋下", () => {
    expect(existingTabReviewAction("off", true, "agy")).toBe("paste");
    expect(existingTabReviewAction("off", true, "codex")).toBe("paste");
    expect(existingTabReviewAction("off", true, "claude")).toBe("paste");
    expect(existingTabReviewAction("off", true, null)).toBe("blocked");
  });
});
