import { describe, expect, it, vi } from "vitest";
import { pastedPaths, quotePath } from "./pastePaths";

// 沒指定平台的測試用 macOS 規則；CI 也在 Windows 上跑，不能依跑測試的機器而定
vi.mock("./platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./platform")>()),
  platform: "mac",
  isMac: true,
}));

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

describe("quotePath（Windows）", () => {
  const quote = (path: string) => quotePath(path, "windows");

  it("一般路徑原樣，反斜線不重複", () => {
    expect(quote("C:\\Users\\me\\下載\\a-b_c.png")).toBe("C:\\Users\\me\\下載\\a-b_c.png");
    expect(quote("C:\\Users\\ME~1\\a.png")).toBe("C:\\Users\\ME~1\\a.png");
  });

  it("有空白或 PowerShell 特殊字元時加雙引號", () => {
    expect(quote("C:\\My Files\\a (1)&b's.png")).toBe('"C:\\My Files\\a (1)&b\'s.png"');
  });

  it("有會被展開的字元時用單引號，裡面的單引號重複兩次", () => {
    expect(quote("C:\\$env\\b's.png")).toBe("'C:\\$env\\b''s.png'");
    expect(quote("C:\\“a”\\b’s.png")).toBe("'C:\\“a”\\b’’s.png'");
  });
});

describe("pastedPaths", () => {
  it("沒有檔案時是空字串", () => {
    expect(pastedPaths([])).toBe("");
  });

  it("多個檔案以空白分隔，結尾多一個空白", () => {
    expect(pastedPaths(["/a/x.png", "/b/y z.jpg"])).toBe("/a/x.png /b/y\\ z.jpg ");
    expect(pastedPaths(["C:\\x.png", "D:\\y z.jpg"], "windows")).toBe('C:\\x.png "D:\\y z.jpg" ');
  });
});
