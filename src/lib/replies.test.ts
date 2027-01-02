import { describe, expect, it } from "vitest";
import { markSeen, nextOpenReply, replyExcerpt } from "./replies";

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

  it("純程式碼區塊回覆退回第一行程式碼，不留空白", () => {
    expect(replyExcerpt("```ts\nconst x = 1;\nconst y = 2;\n```")).toBe("const x = 1;");
  });

  it("超長回覆會截到上限，不會把整份 64KB 塞進 DOM", () => {
    const excerpt = replyExcerpt("很長的一段說明文字。".repeat(200));
    expect(excerpt.length).toBeLessThanOrEqual(240);
    expect(excerpt.startsWith("很長的一段說明文字。")).toBe(true);
  });
});

describe("nextOpenReply", () => {
  const list = (...ids: string[]) => ids.map((id) => ({ id }));

  it("初次載入展開最新一則", () => {
    expect(nextOpenReply(null, null, list("r2", "r1"))).toBe("r2");
    expect(nextOpenReply(null, null, [])).toBeNull();
  });

  it("原本在看最新一則時，新回覆進來自動切到最新的", () => {
    expect(nextOpenReply("r1", "r1", list("r2", "r1"))).toBe("r2");
  });

  it("正在看舊回覆或已手動收合時，新回覆進來不打斷", () => {
    expect(nextOpenReply("r0", "r1", list("r2", "r1", "r0"))).toBe("r0");
    expect(nextOpenReply(null, "r1", list("r2", "r1"))).toBeNull();
  });

  it("原本展開的舊回覆已被淘汰時收回 null", () => {
    expect(nextOpenReply("old", "r1", list("r2", "r1"))).toBeNull();
  });
});

describe("markSeen", () => {
  const seen = { path: "/a", signal: 1 };

  it("沒在看「對話」時有新回覆：維持原紀錄，綠點會亮", () => {
    expect(markSeen(seen, "/a", 2, false)).toBe(seen);
  });

  it("正在看或點開「對話」就算看過", () => {
    expect(markSeen(seen, "/a", 2, true)).toEqual({ path: "/a", signal: 2 });
    expect(markSeen(seen, "/a", 1, true)).toBe(seen);
  });

  it("換專案就重新開始，不會誤亮", () => {
    expect(markSeen(seen, "/b", 5, false)).toEqual({ path: "/b", signal: 5 });
  });
});
