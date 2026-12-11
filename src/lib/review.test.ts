import { describe, expect, it } from "vitest";
import { pruneReviewOrigins, rankReviewTargets, reviewPrompt } from "./review";
import type { Tab } from "./tabs";

const tab = (id: string, path: string, agent?: string): Tab => ({ id, path, agent });

describe("rankReviewTargets", () => {
  it("排除自己，依「原分頁 → 同專案 → 其他專案」排序，且同組內把 off 排在後面", () => {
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

    const ranked = rankReviewTargets(tabs, current, labels, statuses, runningAgents, "t1");
    expect(ranked.map((r) => r.tab.id)).toEqual(["t1", "t4", "t3", "t5"]);
    expect(ranked[0]).toMatchObject({
      label: "other",
      isOrigin: true,
      sameProject: false,
      disabled: false,
      agent: "claude",
    });
    expect(ranked[1]).toMatchObject({
      label: "argus ③",
      isOrigin: false,
      sameProject: true,
      disabled: false,
      agent: "agy",
    });
    expect(ranked[2]).toMatchObject({
      label: "argus ②",
      sameProject: true,
      disabled: true,
      status: "off",
    });
    expect(ranked[3]).toMatchObject({
      label: "other2",
      sameProject: false,
      disabled: false,
      agent: "codex",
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
      null,
    );
    expect(ranked).toHaveLength(1);
    expect(ranked[0].sameProject).toBe(true);
  });
});

describe("reviewPrompt", () => {
  it("產生單行指令且不含換行，避免誤送出", () => {
    const p1 = reviewPrompt("/var/folders/x/argus-review/review-1.md", "review");
    expect(p1).toContain("/var/folders/x/argus-review/review-1.md");
    expect(p1).not.toMatch(/[\r\n]/);

    const p2 = reviewPrompt("C:\\Users\\Alice Smith\\Temp\\review-1.md", "feedback");
    expect(p2).toContain('"C:\\Users\\Alice Smith\\Temp\\review-1.md"');
    expect(p2).not.toMatch(/[\r\n]/);
    expect(p2).not.toBe(p1);
  });
});

describe("pruneReviewOrigins", () => {
  it("關掉分頁時移除以它為審查者或原分頁的紀錄", () => {
    const origins = { tabB: "tabA", tabC: "tabB", tabE: "tabD" };
    expect(pruneReviewOrigins(origins, "tabB")).toEqual({ tabE: "tabD" });
    expect(pruneReviewOrigins(origins, "unknown")).toBe(origins);
  });
});
