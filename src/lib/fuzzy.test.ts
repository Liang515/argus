import { describe, expect, it } from "vitest";
import {
  closedProjects,
  fuzzyScore,
  MAX_LISTED,
  moveSelection,
  pushRecent,
  rank,
  searchPool,
} from "./fuzzy";

describe("fuzzyScore", () => {
  it("字元依序出現才算符合", () => {
    expect(fuzzyScore("tc", "tidy-cart")).not.toBeNull();
    expect(fuzzyScore("ct", "tidy-cart")).not.toBeNull();
    expect(fuzzyScore("xyz", "tidy-cart")).toBeNull();
  });
  it("連續命中與字首命中分數較高", () => {
    const contiguous = fuzzyScore("map", "mapview") as number;
    const scattered = fuzzyScore("map", "m-a-p") as number;
    expect(contiguous).toBeGreaterThan(scattered);
    const wordStart = fuzzyScore("c", "tidy-cart") as number;
    const middle = fuzzyScore("a", "tidy-cart") as number;
    expect(wordStart).toBeGreaterThan(middle);
  });
  it("空字串全部符合，忽略大小寫與空白", () => {
    expect(fuzzyScore("", "abc")).toBe(0);
    expect(fuzzyScore("Ty C", "tidy-cart")).not.toBeNull();
  });
});

describe("rank", () => {
  const items = [
    { name: "invoice-tool", path: "/home/me/code/invoice-tool" },
    { name: "map-viewer", path: "/home/me/code/map-viewer" },
    { name: "chat-terminal", path: "/home/me/code/chat-terminal" },
  ];
  const fields = (i: (typeof items)[number]) => [i.name, i.path];

  it("最相關的排最前面，完全不符合的濾掉", () => {
    expect(rank(items, "map", fields)[0].name).toBe("map-viewer");
    expect(rank(items, "ct", fields)[0].name).toBe("chat-terminal");
    expect(rank(items, "zzz", fields)).toEqual([]);
  });
  it("空查詢維持原順序", () => {
    expect(rank(items, " ", fields)).toEqual(items);
  });
});

describe("moveSelection", () => {
  it("wraps around at both ends", () => {
    expect(moveSelection(0, 1, 3)).toBe(1);
    expect(moveSelection(2, 1, 3)).toBe(0);
    expect(moveSelection(0, -1, 3)).toBe(2);
  });

  it("stays at the start when nothing matches", () => {
    expect(moveSelection(0, 1, 0)).toBe(0);
    expect(moveSelection(0, -1, 0)).toBe(0);
  });
});

describe("pushRecent", () => {
  it("移到最前面、去重、限制數量", () => {
    expect(pushRecent(["/a", "/b", "/c"], "/b")).toEqual(["/b", "/a", "/c"]);
    expect(pushRecent(["/a", "/b"], "/c", 2)).toEqual(["/c", "/a"]);
  });
});

describe("searchPool", () => {
  const items = Array.from({ length: 41 }, (_, i) => `/p/${i}`);

  it("沒打字時只列前面幾個", () => {
    expect(searchPool(items, "")).toHaveLength(MAX_LISTED);
    expect(searchPool(items, "  ")).toHaveLength(MAX_LISTED);
  });
  it("打字時搜全部，排在上限之後的也找得到", () => {
    expect(rank(searchPool(items, "34"), "34", (p) => [p])).toContain("/p/34");
  });
});

describe("closedProjects", () => {
  it("打字時也搜得到近況裡的專案，去重且不列已開的", () => {
    expect(closedProjects(["/a", "/b"], ["/b", "/2048", "/open"], new Set(["/open"]), "2")).toEqual(
      ["/a", "/b", "/2048"],
    );
  });
  it("沒打字時只列最近開過的", () => {
    expect(closedProjects(["/a", "/open"], ["/2048"], new Set(["/open"]), "")).toEqual(["/a"]);
  });
  it("最近開過的保留 100 個，沒打字時只列前 30 個", () => {
    let recent: string[] = [];
    for (let i = 0; i < 120; i++) recent = pushRecent(recent, `/p/${i}`);
    expect(recent).toHaveLength(100);
    expect(closedProjects(recent, [], new Set(), "")).toHaveLength(MAX_LISTED);
  });
});
