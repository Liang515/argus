/** 視窗比這窄時，側欄自動藏起來，把空間留給終端機。 */
export const NARROW_WIDTH = 900;
/** 視窗比這窄時，頂列按鈕再收一級（只留圖示），把空間留給分頁。 */
export const TIGHT_WIDTH = 600;

/** 側欄最窄寬度（容納頂部按鈕與四個分頁籤）。 */
export const SIDEBAR_MIN_WIDTH = 260;
/** 未手動調整時的預設上限（相當於先前的 clamp(260px, 26%, 420px)）。 */
export const SIDEBAR_DEFAULT_MAX = 420;
export const SIDEBAR_DEFAULT_RATIO = 0.26;
/** 側欄最多佔視窗的比例，並至少留給終端機這麼多空間。 */
export const SIDEBAR_MAX_RATIO = 0.65;
export const MIN_TERMINAL_WIDTH = 400;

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

/** 沒手動調過寬度時的預設寬度：隨視窗比例縮放，落在 260–420px。 */
export function defaultSidebarWidth(windowWidth: number): number {
  return Math.round(
    Math.min(SIDEBAR_DEFAULT_MAX, Math.max(SIDEBAR_MIN_WIDTH, windowWidth * SIDEBAR_DEFAULT_RATIO)),
  );
}

/** 在目前視窗寬度下，側欄最寬可以拉到多少（至少保留終端機最小寬度）。 */
export function maxSidebarWidth(windowWidth: number): number {
  return Math.max(
    SIDEBAR_MIN_WIDTH,
    Math.min(windowWidth - MIN_TERMINAL_WIDTH, Math.round(windowWidth * SIDEBAR_MAX_RATIO)),
  );
}

/** 把使用者偏好的寬度（或預設寬度）夾在這個視窗允許的範圍內；不覆蓋原本記住的偏好。 */
export function clampSidebarWidth(preferred: number | null, windowWidth: number): number {
  const max = maxSidebarWidth(windowWidth);
  const target = preferred ?? defaultSidebarWidth(windowWidth);
  return Math.round(Math.min(max, Math.max(SIDEBAR_MIN_WIDTH, target)));
}

/** 解析存在 localStorage 的寬度；壞掉或小於下限就退回預設（null）。 */
export function parseSidebarWidth(raw: string | null): number | null {
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < SIDEBAR_MIN_WIDTH) return null;
  return Math.round(n);
}
