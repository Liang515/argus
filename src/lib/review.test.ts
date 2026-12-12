import { describe, expect, it } from "vitest";
import {
  PENDING_REVIEW_TTL_MS,
  pendingReviewStep,
  rankReviewTargets,
  reviewLaunchAgents,
  reviewPrompt,
} from "./review";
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

  it("預設 agent 是 Codex（無法判斷就緒）時停用", () => {
    const ranked = rankReviewTargets(
      [current, tab("b", "/repo", "codex")],
      current,
      {},
      statuses,
      {},
      ["claude", "codex"],
    );
    expect(ranked[0]).toMatchObject({ offline: true, disabled: true, agent: "codex" });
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

describe("reviewLaunchAgents", () => {
  it("只列出有安裝且能判斷就緒的 agent，維持安裝清單順序", () => {
    expect(reviewLaunchAgents(["claude", "agy", "codex"])).toEqual(["claude", "agy"]);
    expect(reviewLaunchAgents(["agy", "codex"])).toEqual(["agy"]);
    expect(reviewLaunchAgents(["codex"])).toEqual([]);
  });
});

describe("pendingReviewStep", () => {
  const pending = { prompt: "p", agent: "agy" as const, expiresAt: 1000 + PENDING_REVIEW_TTL_MS };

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
