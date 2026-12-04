import { describe, expect, it } from "vitest";
import { pastedPaths, quotePath } from "./pastePaths";

describe("quotePath", () => {
  it("一般路徑原樣", () => {
    expect(quotePath("/Users/me/Downloads/a-b_c.png")).toBe("/Users/me/Downloads/a-b_c.png");
  });

  it("空白與 shell 特殊字元加反斜線，中文不動", () => {
    expect(quotePath("/Users/me/Downloads/截圖 2026-12-04 下午2.48.06.png")).toBe(
      "/Users/me/Downloads/截圖\\ 2026-12-04\\ 下午2.48.06.png",
    );
    expect(quotePath("/tmp/a (1)&b's$x.png")).toBe("/tmp/a\\ \\(1\\)\\&b\\'s\\$x.png");
  });

  it("有換行時改用單引號", () => {
    expect(quotePath("/tmp/a\nb's.png")).toBe("'/tmp/a\nb'\\''s.png'");
  });
});

describe("pastedPaths", () => {
  it("沒有檔案時是空字串", () => {
    expect(pastedPaths([])).toBe("");
  });

  it("多個檔案以空白分隔，結尾多一個空白", () => {
    expect(pastedPaths(["/a/x.png", "/b/y z.jpg"])).toBe("/a/x.png /b/y\\ z.jpg ");
  });
});
