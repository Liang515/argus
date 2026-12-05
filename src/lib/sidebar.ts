/** 視窗比這窄時，側欄自動藏起來，把空間留給終端機。 */
export const NARROW_WIDTH = 900;

export interface SidebarState {
  /** 使用者用 ⌘B 或按鈕選的開關，會記住 */
  pref: boolean;
  /** 視窗太窄 */
  narrow: boolean;
  /** 窄視窗時暫時叫出來（不改 pref） */
  peek: boolean;
}

/** 側欄現在要不要顯示：自動收起只會藏，不會替使用者打開。 */
export function sidebarVisible(s: SidebarState): boolean {
  return s.narrow ? s.peek : s.pref;
}

/** 按 ⌘B 或收合／展開按鈕。窄視窗時只是暫時開關，不改記住的設定。 */
export function toggleSidebar(s: SidebarState): SidebarState {
  if (!s.narrow) return { ...s, pref: !s.pref, peek: false };
  if (sidebarVisible(s)) return { ...s, peek: false };
  return { ...s, peek: true };
}

/** 視窗寬度變了。跨過門檻時清掉暫時狀態，回到記住的設定。 */
export function resizeSidebar(s: SidebarState, width: number): SidebarState {
  const narrow = width < NARROW_WIDTH;
  if (narrow === s.narrow) return s;
  return { ...s, narrow, peek: false };
}
