import { describe, expect, it } from "vitest";
import {
  clampSidebarWidth,
  defaultSidebarWidth,
  MIN_TERMINAL_WIDTH,
  maxSidebarWidth,
  NARROW_WIDTH,
  parseSidebarWidth,
  resizeSidebar,
  SIDEBAR_DEFAULT_MAX,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_VIEWS,
  type SidebarState,
  sidebarVisible,
  toggleSidebar,
  toolbarLabels,
} from "./sidebar";

const wide = (pref: boolean): SidebarState => ({ pref, narrow: false, peek: false });
const WIDE = NARROW_WIDTH + 100;
const NARROW = NARROW_WIDTH - 100;

describe("sidebar", () => {
  it("寬視窗照記住的設定", () => {
    expect(sidebarVisible(wide(true))).toBe(true);
    expect(sidebarVisible(wide(false))).toBe(false);
  });

  it("寬視窗按 ⌘B 改記住的設定", () => {
    expect(toggleSidebar(wide(true)).pref).toBe(false);
    expect(toggleSidebar(wide(false)).pref).toBe(true);
  });

  it("視窗變窄自動藏起來，拉寬後恢復", () => {
    const narrow = resizeSidebar(wide(true), NARROW);
    expect(sidebarVisible(narrow)).toBe(false);
    expect(narrow.pref).toBe(true);
    expect(sidebarVisible(resizeSidebar(narrow, WIDE))).toBe(true);
  });

  it("使用者收起的，拉寬也不會自動打開", () => {
    const s = resizeSidebar(resizeSidebar(wide(false), NARROW), WIDE);
    expect(sidebarVisible(s)).toBe(false);
  });

  it("窄視窗按 ⌘B 暫時顯示，不改記住的設定", () => {
    for (const pref of [true, false]) {
      const shown = toggleSidebar(resizeSidebar(wide(pref), NARROW));
      expect(sidebarVisible(shown)).toBe(true);
      expect(shown.pref).toBe(pref);
      const hidden = toggleSidebar(shown);
      expect(sidebarVisible(hidden)).toBe(false);
      expect(hidden.pref).toBe(pref);
    }
  });

  it("暫時顯示後拉寬，回到記住的設定", () => {
    const shown = toggleSidebar(resizeSidebar(wide(false), NARROW));
    expect(sidebarVisible(resizeSidebar(shown, WIDE))).toBe(false);
  });

  it("窄視窗內調整寬度不影響暫時顯示", () => {
    const shown = toggleSidebar(resizeSidebar(wide(true), NARROW));
    expect(sidebarVisible(resizeSidebar(shown, NARROW - 50))).toBe(true);
  });
});

describe("sidebar width", () => {
  it("未手動調整時依視窗比例落在 288–420px", () => {
    expect(defaultSidebarWidth(900)).toBe(SIDEBAR_MIN_WIDTH);
    expect(defaultSidebarWidth(1440)).toBe(374);
    expect(defaultSidebarWidth(2000)).toBe(SIDEBAR_DEFAULT_MAX);
    expect(clampSidebarWidth(null, 1440)).toBe(374);
  });

  it("寬視窗允許拖寬超過原本 420px 上限，但仍受比例與終端機最小寬度限制", () => {
    expect(clampSidebarWidth(680, 1440)).toBe(680);
    expect(maxSidebarWidth(1440)).toBe(936);
    expect(clampSidebarWidth(1200, 1440)).toBe(936);
    // 視窗 950px 時終端機至少留 MIN_TERMINAL_WIDTH，側欄上限為 550px
    expect(maxSidebarWidth(950)).toBe(950 - MIN_TERMINAL_WIDTH);
    expect(clampSidebarWidth(680, 950)).toBe(950 - MIN_TERMINAL_WIDTH);
  });

  it("窄視窗暫時顯示時不低於最小寬度，也不把終端機擠死", () => {
    expect(clampSidebarWidth(680, 800)).toBe(800 - MIN_TERMINAL_WIDTH);
    expect(clampSidebarWidth(680, 600)).toBe(SIDEBAR_MIN_WIDTH);
    expect(clampSidebarWidth(100, 1440)).toBe(SIDEBAR_MIN_WIDTH);
  });

  it("解析記住的寬度：壞掉、太小或空值都退回預設", () => {
    expect(parseSidebarWidth("540")).toBe(540);
    expect(parseSidebarWidth("540.6")).toBe(541);
    expect(parseSidebarWidth(null)).toBeNull();
    expect(parseSidebarWidth("")).toBeNull();
    expect(parseSidebarWidth("abc")).toBeNull();
    expect(parseSidebarWidth("NaN")).toBeNull();
    expect(parseSidebarWidth("Infinity")).toBeNull();
    expect(parseSidebarWidth("259")).toBeNull();
    // 舊版存的 260–287 拉到新下限，不退回預設
    expect(parseSidebarWidth("265")).toBe(SIDEBAR_MIN_WIDTH);
  });

  describe("頂列顯示哪些字", () => {
    const text = { replies: 25, activity: 42, changes: 48, handoff: 44, finder: 36, editor: 62 };
    const at = (width: number) => [...toolbarLabels(width, text, 30)];

    it("最窄時都只有圖示，變寬後先 Finder、再編輯器，最後四個分頁籤一起顯示", () => {
      expect(at(SIDEBAR_MIN_WIDTH)).toEqual([]);
      expect(at(330)).toEqual(["finder"]);
      expect(at(395)).toEqual(["finder", "editor"]);
      // 236 + Finder 40 + 編輯器 66 + 分頁籤 175 + 檔案數 30
      expect(at(546)).toEqual(["finder", "editor"]);
      expect(at(547)).toEqual(["finder", "editor", "replies", "activity", "changes", "handoff"]);
    });

    it("越寬只會越多，而且不管選中哪個分頁籤都放得下", () => {
      let before = 0;
      for (let width = SIDEBAR_MIN_WIDTH; width <= 700; width++) {
        const shown = toolbarLabels(width, text, 30);
        expect(shown.size).toBeGreaterThanOrEqual(before);
        before = shown.size;
        for (const selected of SIDEBAR_VIEWS) {
          const items = new Set([...shown, selected]);
          const labels = [...items].reduce((sum, item) => sum + 4 + text[item], 0);
          expect(236 + labels + (shown.has("changes") ? 30 : 0)).toBeLessThanOrEqual(width);
        }
      }
    });

    it("編輯器名稱短就早一點顯示", () => {
      expect(toolbarLabels(360, { ...text, editor: 20 }, 30).has("editor")).toBe(true);
      expect(toolbarLabels(360, text, 30).has("editor")).toBe(false);
    });
  });
});
