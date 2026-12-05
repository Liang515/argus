import { describe, expect, it } from "vitest";
import {
  NARROW_WIDTH,
  resizeSidebar,
  type SidebarState,
  sidebarVisible,
  toggleSidebar,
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
