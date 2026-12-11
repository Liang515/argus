import { describe, expect, it } from "vitest";
import { replyExcerpt } from "./replies";

describe("replyExcerpt", () => {
  it("去掉標題、粗體、行內程式碼和連結語法", () => {
    expect(
      replyExcerpt("## 完成\n\n**撞檔警示**已合併，見 [PR #1](https://x) 和 `src/App.tsx`。"),
    ).toBe("完成 撞檔警示已合併，見 PR #1 和 src/App.tsx。");
  });

  it("略過程式碼區塊", () => {
    expect(replyExcerpt("要先跑：\n```sh\nnpm test\n```\n通過了。")).toBe("要先跑： 通過了。");
  });

  it("表格只留內容、去掉分隔列", () => {
    expect(replyExcerpt("| 項目 | 結果 |\n| --- | --- |\n| lint | 通過 |")).toBe(
      "項目 · 結果 lint · 通過",
    );
  });

  it("清單與引言去掉符號", () => {
    expect(replyExcerpt("- 第一點\n1. 第二點\n> 引言\n---")).toBe("第一點 第二點 引言");
  });

  it("不會把檔名裡的底線當成斜體", () => {
    expect(replyExcerpt("改了 snake_case_name 和 __init__")).toBe(
      "改了 snake_case_name 和 __init__",
    );
  });
});
