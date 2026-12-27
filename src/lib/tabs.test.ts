import { describe, expect, it, vi } from "vitest";
import {
  activeAfterClose,
  dropIndex,
  hiddenTabIds,
  insertAfter,
  insertByProject,
  moveTab,
  overflowAlerts,
  resolveSelect,
  scrollDelta,
  shortcutAction,
  shortPath,
  type Tab,
  tabDigit,
  tabLabels,
  tabName,
  tabsShowingBranch,
} from "./tabs";

// 沒指定平台的測試用 macOS 規則；CI 也在 Windows 上跑，不能依跑測試的機器而定
vi.mock("./platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./platform")>()),
  platform: "mac",
  isMac: true,
}));

const key = (k: string, extra: Partial<KeyboardEvent> = {}) => ({
  metaKey: true,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  key: k,
  code: "",
  ...extra,
});

const tabs: Tab[] = [
  { id: "a", path: "/p/a" },
  { id: "b", path: "/p/b" },
  { id: "c", path: "/p/c" },
];

describe("tabName", () => {
  it("取最後一段資料夾名稱", () => {
    expect(tabName("/Users/x/專案/argus")).toBe("argus");
    expect(tabName("/Users/x/repo/")).toBe("repo");
    expect(tabName("/")).toBe("/");
  });
});

describe("tabLabels", () => {
  it("同資料夾的分頁依序編號，其他維持資料夾名稱", () => {
    const labels = tabLabels([
      { id: "a", path: "/p/map-viewer" },
      { id: "b", path: "/p/weather" },
      { id: "c", path: "/p/map-viewer" },
      { id: "d", path: "/p/map-viewer" },
    ]);
    expect(labels).toEqual({ a: "map-viewer", b: "weather", c: "map-viewer ②", d: "map-viewer ③" });
  });
});

describe("shortcutAction", () => {
  it("Cmd+T / Cmd+W / Cmd+數字", () => {
    expect(shortcutAction(key("t"))).toEqual({ type: "new" });
    expect(shortcutAction(key("W"))).toEqual({ type: "close" });
    expect(shortcutAction(key("2"))).toEqual({ type: "select", index: 1 });
    expect(shortcutAction(key("9"))).toEqual({ type: "select", index: -1 });
    expect(shortcutAction(key("k"))).toEqual({ type: "palette" });
    expect(shortcutAction(key("p"))).toEqual({ type: "palette" });
    expect(shortcutAction(key("j"))).toEqual({ type: "recap" });
    expect(shortcutAction(key("j", { ctrlKey: true }))).toBeNull();
    expect(shortcutAction(key("b"))).toEqual({ type: "sidebar" });
    expect(shortcutAction(key("/", { code: "Slash" }))).toEqual({ type: "help" });
    expect(shortcutAction(key("T", { shiftKey: true, code: "KeyT" }))).toEqual({
      type: "duplicate",
    });
  });

  it("Cmd+Shift+A 選 agent；Cmd+A 仍是全選，不攔", () => {
    expect(shortcutAction(key("A", { shiftKey: true, code: "KeyA" }))).toEqual({ type: "agents" });
    expect(shortcutAction(key("a", { code: "KeyA" }))).toBeNull();
    const win = { metaKey: false, ctrlKey: true, code: "KeyA" };
    expect(shortcutAction(key("A", { ...win, shiftKey: true }), "windows")).toEqual({
      type: "agents",
    });
    expect(shortcutAction(key("a", win), "windows")).toBeNull();
  });

  it("Cmd+Shift+← → 移動分頁", () => {
    expect(shortcutAction(key("ArrowLeft", { shiftKey: true, code: "ArrowLeft" }))).toEqual({
      type: "move",
      delta: -1,
    });
    expect(shortcutAction(key("ArrowRight", { shiftKey: true, code: "ArrowRight" }))).toEqual({
      type: "move",
      delta: 1,
    });
  });

  it("Cmd+Shift+[ ] 切換前後分頁", () => {
    expect(shortcutAction(key("}", { shiftKey: true, code: "BracketRight" }))).toEqual({
      type: "next",
    });
    expect(shortcutAction(key("{", { shiftKey: true, code: "BracketLeft" }))).toEqual({
      type: "prev",
    });
  });

  it("其他按鍵交給終端機", () => {
    expect(shortcutAction(key("t", { metaKey: false }))).toBeNull();
    expect(shortcutAction(key("c"))).toBeNull();
    expect(shortcutAction(key("t", { ctrlKey: true }))).toBeNull();
    expect(shortcutAction(key("0"))).toBeNull();
  });
});

describe("resolveSelect", () => {
  it("依序號或前後切換，並循環", () => {
    expect(resolveSelect(tabs, "a", { type: "select", index: 1 })).toBe("b");
    expect(resolveSelect(tabs, "a", { type: "select", index: 5 })).toBeNull();
    expect(resolveSelect(tabs, "a", { type: "select", index: -1 })).toBe("c");
    expect(resolveSelect(tabs, "c", { type: "next" })).toBe("a");
    expect(resolveSelect(tabs, "a", { type: "prev" })).toBe("c");
    expect(resolveSelect([], null, { type: "next" })).toBeNull();
  });
});

describe("insertByProject", () => {
  const tab = (id: string, path: string): Tab => ({ id, path });
  const open = [tab("a", "/x"), tab("b", "/x"), tab("c", "/y")];
  const ids = (t: Tab[]) => t.map((x) => x.id).join("");
  it("專案已開著：排在同專案最後一個分頁右邊，不取代舊的", () => {
    expect(ids(insertByProject(open, tab("n", "/x")))).toBe("abnc");
    expect(ids(insertByProject(open, tab("n", "/y")))).toBe("abcn");
  });
  it("專案還沒開：放最後", () => {
    expect(ids(insertByProject(open, tab("n", "/z")))).toBe("abcn");
    expect(ids(insertByProject([], tab("n", "/z")))).toBe("n");
  });
});

describe("moveTab", () => {
  const ids = (t: Tab[]) => t.map((x) => x.id).join("");
  it("移到指定位置", () => {
    expect(ids(moveTab(tabs, "a", 2))).toBe("bca");
    expect(ids(moveTab(tabs, "c", 0))).toBe("cab");
    expect(ids(moveTab(tabs, "b", 0))).toBe("bac");
  });
  it("超出範圍停在頭尾，位置不變回傳原陣列", () => {
    expect(ids(moveTab(tabs, "a", -1))).toBe("abc");
    expect(ids(moveTab(tabs, "b", 9))).toBe("acb");
    expect(moveTab(tabs, "b", 1)).toBe(tabs);
    expect(moveTab(tabs, "zz", 0)).toBe(tabs);
  });
});

describe("dropIndex", () => {
  // 三個分頁，中線在 x = 50 / 150 / 250
  const mids = [50, 150, 250];
  const ids = (from: number, x: number) => {
    const order = moveTab(tabs, tabs[from].id, dropIndex(mids, from, x));
    return order.map((t) => t.id).join("");
  };
  it("往右拖過別人的中線才換位置", () => {
    expect(ids(0, 140)).toBe("abc");
    expect(ids(0, 160)).toBe("bac");
    expect(ids(0, 300)).toBe("bca");
  });
  it("往左拖", () => {
    expect(ids(2, 160)).toBe("abc");
    expect(ids(2, 140)).toBe("acb");
    expect(ids(2, 10)).toBe("cab");
  });
});

describe("activeAfterClose", () => {
  it("關背景分頁不影響目前分頁", () => {
    expect(activeAfterClose(tabs, "c", "a")).toBe("a");
  });
  it("關目前分頁時選右邊，最後一個則選左邊", () => {
    expect(activeAfterClose(tabs, "b", "b")).toBe("c");
    expect(activeAfterClose(tabs, "c", "c")).toBe("b");
  });
  it("全部關完回傳 null", () => {
    expect(activeAfterClose([tabs[0]], "a", "a")).toBeNull();
  });
});

describe("hiddenTabIds", () => {
  const view = { left: 100, right: 500 };
  it("完全或部分在可見範圍外的分頁都算看不到", () => {
    const tabs = [
      { id: "a", left: 100, right: 220 },
      { id: "b", left: 224, right: 344 },
      { id: "c", left: 440, right: 560 }, // 右邊被切掉
      { id: "d", left: 564, right: 684 }, // 完全在右邊外
      { id: "e", left: -30, right: 90 }, // 捲到左邊外
    ];
    expect(hiddenTabIds(view, tabs)).toEqual(["c", "d", "e"]);
  });
  it("差幾個像素（邊框、小數）不算被切掉", () => {
    expect(hiddenTabIds(view, [{ id: "a", left: 98, right: 502 }])).toEqual([]);
  });
});

describe("scrollDelta", () => {
  const view = { left: 100, right: 500 };
  it("完全在可見區內不捲動；左邊或右邊超出時補齊整數像素", () => {
    expect(scrollDelta(view, { left: 100, right: 220 })).toBe(0);
    expect(scrollDelta(view, { left: 380, right: 500 })).toBe(0);
    expect(scrollDelta(view, { left: 440, right: 520.3 })).toBe(21);
    expect(scrollDelta(view, { left: 89.4, right: 210 })).toBe(-11);
  });
});

describe("overflowAlerts", () => {
  it("列出所有出現的狀態，依等你確認、已完成、執行中排序", () => {
    expect(overflowAlerts(["running", "done", "needs-input"])).toEqual([
      "needs-input",
      "done",
      "running",
    ]);
    expect(overflowAlerts(["done", "done", "running", "done"])).toEqual(["done", "running"]);
    expect(overflowAlerts(["idle", "running", "off"])).toEqual(["running"]);
  });
  it("只有待命或沒有 agent 時不提醒", () => {
    expect(overflowAlerts(["idle", "off"])).toEqual([]);
    expect(overflowAlerts([])).toEqual([]);
  });
});

describe("字體縮放快捷鍵", () => {
  it("⌘＝、⌘⇧＝（⌘＋）放大，⌘－ 縮小，⌘0 恢復", () => {
    expect(shortcutAction(key("=", { code: "Equal" }))).toEqual({ type: "zoom", delta: 1 });
    expect(shortcutAction(key("+", { code: "Equal", shiftKey: true }))).toEqual({
      type: "zoom",
      delta: 1,
    });
    expect(shortcutAction(key("-", { code: "Minus" }))).toEqual({ type: "zoom", delta: -1 });
    expect(shortcutAction(key("0", { code: "Digit0" }))).toEqual({ type: "zoom", delta: 0 });
  });
});

describe("Windows 路徑", () => {
  it("分頁標題取最後一段，反斜線也算", () => {
    expect(tabName("C:\\Users\\me\\argus")).toBe("argus");
    expect(tabName("C:\\Users\\me\\argus\\")).toBe("argus");
  });
  it("家目錄縮寫成 ~", () => {
    expect(shortPath("C:\\Users\\me\\argus")).toBe("~\\argus");
    expect(shortPath("/Users/me/argus")).toBe("~/argus");
    expect(shortPath("D:\\work")).toBe("D:\\work");
  });
});

describe("Windows 快捷鍵（Ctrl+Shift，同 Windows Terminal）", () => {
  const win = (code: string, extra: Partial<KeyboardEvent> = {}) =>
    shortcutAction(
      { metaKey: false, ctrlKey: true, altKey: false, shiftKey: true, key: "", code, ...extra },
      "windows",
    );
  it("字母要 Ctrl+Shift", () => {
    expect(win("KeyT")).toEqual({ type: "new" });
    expect(win("KeyD")).toEqual({ type: "duplicate" });
    expect(win("KeyW")).toEqual({ type: "close" });
    expect(win("KeyK")).toEqual({ type: "palette" });
    expect(win("KeyP")).toEqual({ type: "palette" });
    expect(win("KeyJ")).toEqual({ type: "recap" });
    expect(win("KeyB")).toEqual({ type: "sidebar" });
    expect(win("Slash")).toEqual({ type: "help" });
    expect(win("PageUp")).toEqual({ type: "move", delta: -1 });
    expect(win("PageDown")).toEqual({ type: "move", delta: 1 });
  });
  it("單純 Ctrl+字母留給終端機（Ctrl+C、Ctrl+K、Ctrl+W）", () => {
    for (const code of ["KeyC", "KeyK", "KeyW", "KeyT", "KeyJ"]) {
      expect(win(code, { shiftKey: false })).toBeNull();
    }
    expect(win("KeyC")).toBeNull();
  });
  it("Ctrl+Tab 切換、Ctrl+數字跳分頁、Ctrl+= − 0 縮放", () => {
    expect(win("Tab", { shiftKey: false })).toEqual({ type: "next" });
    expect(win("Tab")).toEqual({ type: "prev" });
    expect(win("Digit2", { shiftKey: false })).toEqual({ type: "select", index: 1 });
    expect(win("Digit9", { shiftKey: false })).toEqual({ type: "select", index: -1 });
    expect(win("Equal", { shiftKey: false })).toEqual({ type: "zoom", delta: 1 });
    expect(win("Minus", { shiftKey: false })).toEqual({ type: "zoom", delta: -1 });
    expect(win("Digit0", { shiftKey: false })).toEqual({ type: "zoom", delta: 0 });
    expect(win("NumpadAdd", { shiftKey: false })).toEqual({ type: "zoom", delta: 1 });
    expect(win("NumpadSubtract", { shiftKey: false })).toEqual({ type: "zoom", delta: -1 });
  });
  it("⌘ 組合在 Windows 上不觸發，Ctrl 組合在 macOS 上也不觸發", () => {
    expect(win("KeyT", { ctrlKey: false, metaKey: true, shiftKey: false })).toBeNull();
    expect(
      shortcutAction(
        { metaKey: false, ctrlKey: true, altKey: false, shiftKey: true, key: "t", code: "KeyT" },
        "mac",
      ),
    ).toBeNull();
  });
});

describe("tabsShowingBranch", () => {
  const tab = (id: string, path: string): Tab => ({ id, path });

  it("只有目前分頁顯示分支", () => {
    const tabs = [tab("a", "/x/argus"), tab("b", "/x/typhoon-cast"), tab("c", "/x/riskmap")];
    expect([...tabsShowingBranch(tabs, "b")]).toEqual(["b"]);
  });

  it("同名專案（例如 worktree）都保留分支", () => {
    const tabs = [tab("a", "/x/argus"), tab("b", "/wt/argus"), tab("c", "/x/riskmap")];
    expect([...tabsShowingBranch(tabs, "c")].sort()).toEqual(["a", "b", "c"]);
  });

  it("同一個資料夾開兩個分頁不顯示分支（分支一樣，已用 ② 區分）", () => {
    const tabs = [tab("a", "/x/site"), tab("b", "/x/argus"), tab("c", "/x/site")];
    expect([...tabsShowingBranch(tabs, "b")]).toEqual(["b"]);
  });

  it("沒有目前分頁時只看同名", () => {
    expect(tabsShowingBranch([tab("a", "/x/argus")], null).size).toBe(0);
  });
});

describe("tabDigit", () => {
  it("前 8 個照位置，9 是最後一個分頁", () => {
    expect(tabDigit(0, 26)).toBe(1);
    expect(tabDigit(7, 26)).toBe(8);
    expect(tabDigit(8, 26)).toBeNull();
    expect(tabDigit(25, 26)).toBe(9);
    expect(tabDigit(8, 9)).toBe(9);
    expect(tabDigit(2, 3)).toBe(3);
  });
  it("標示的數字和實際切過去的分頁一致", () => {
    const tabs = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, path: `/p/${i}` }));
    tabs.forEach((tab, i) => {
      const digit = tabDigit(i, tabs.length);
      if (digit === null) return;
      const action = shortcutAction(
        {
          key: String(digit),
          code: `Digit${digit}`,
          metaKey: true,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
        },
        "mac",
      );
      expect(action && resolveSelect(tabs, null, action)).toBe(tab.id);
    });
  });
});

describe("insertAfter", () => {
  const added: Tab = { id: "n", path: "/p/b" };
  const order = (sourceId: string) => insertAfter(tabs, sourceId, added).map((t) => t.id);

  it("放在來源分頁的右邊", () => {
    expect(order("b")).toEqual(["a", "b", "n", "c"]);
    expect(order("c")).toEqual(["a", "b", "c", "n"]);
  });

  it("來源已經關掉就放最前面", () => {
    expect(order("gone")).toEqual(["n", "a", "b", "c"]);
  });
});
