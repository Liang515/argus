import { describe, expect, it } from "vitest";
import { diffStatsSummary, firstChangedLine, parseUnifiedDiff } from "./diff";

describe("parseUnifiedDiff", () => {
  it("解析 hunk、新增、刪除、上下文與行號", () => {
    const raw = [
      "@@ -10,3 +10,4 @@ fn demo()",
      " keep",
      "-old",
      "+new1",
      "+new2",
      "\\ No newline at end of file",
    ].join("\n");
    expect(parseUnifiedDiff(raw)).toEqual([
      { kind: "hunk", text: "@@ -10,3 +10,4 @@ fn demo()" },
      { kind: "ctx", text: " keep", oldLine: 10, newLine: 10 },
      { kind: "del", text: "-old", oldLine: 11 },
      { kind: "add", text: "+new1", newLine: 11 },
      { kind: "add", text: "+new2", newLine: 12 },
      { kind: "ctx", text: "\\ No newline at end of file" },
    ]);
  });

  it("空字串回傳空陣列", () => {
    expect(parseUnifiedDiff("")).toEqual([]);
  });
});

describe("firstChangedLine", () => {
  it("優先回傳第一行新增的行號，純刪除時退回附近的新行號", () => {
    const withAdd = parseUnifiedDiff("@@ -5,2 +5,3 @@\n a\n+b\n c");
    expect(firstChangedLine(withAdd)).toBe(6);

    const onlyDel = parseUnifiedDiff("@@ -8,2 +8,1 @@\n-gone\n stay");
    expect(firstChangedLine(onlyDel)).toBe(8);
  });
});

describe("diffStatsSummary", () => {
  it("加總有數值的檔案增刪行數並忽略未追蹤或二進位檔", () => {
    expect(
      diffStatsSummary([
        { code: " M", path: "a.ts", added: 10, deleted: 3 },
        { code: "??", path: "new.ts" },
        { code: "A ", path: "b.ts", added: 5, deleted: 0 },
      ]),
    ).toEqual({ added: 15, deleted: 3 });
  });
});
