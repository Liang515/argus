/** 視窗比這窄時，側欄自動藏起來，把空間留給終端機。 */
export const NARROW_WIDTH = 900;
/** 視窗比這窄時，頂列按鈕再收一級（只留圖示），把空間留給分頁。 */
export const TIGHT_WIDTH = 600;

/** 側欄最窄寬度：頂列放得下四個分頁籤（選中的有字、其他只有圖示）和右邊三顆按鈕。 */
export const SIDEBAR_MIN_WIDTH = 288;
/** 舊版的下限：以前存的寬度可能落在這裡到新下限之間。 */
const LEGACY_MIN_WIDTH = 260;
/** 頂列全部只有圖示時佔的寬度（按鈕、間距、分隔線、邊框約 233），多留一點避免剛好擠到。 */
const TOOLBAR_ICONS_WIDTH = 236;
/** 圖示和字之間的間距。 */
const LABEL_GAP = 4;

/** 側欄的四個分頁籤，依畫面由左到右。 */
export const SIDEBAR_VIEWS = ["replies", "activity", "changes", "handoff"] as const;
export type SidebarView = (typeof SIDEBAR_VIEWS)[number];
export type ToolbarItem = SidebarView | "finder" | "editor";
/** 側欄變寬時依這個順序顯示字；四個分頁籤是同一組，放得下全部才一起顯示。 */
const LABEL_STEPS: readonly (readonly ToolbarItem[])[] = [["finder"], ["editor"], SIDEBAR_VIEWS];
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

/** 沒手動調過寬度時的預設寬度：隨視窗比例縮放，落在 288–420px。 */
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

/**
 * 頂列哪些按鈕要顯示字：依 LABEL_STEPS 一步一步加，放不下就停。
 * textWidths 是各按鈕字的寬度；changes 展開後會多出檔案數，另外用 countWidth 算。
 * 分頁籤還沒展開時只有選中的有字，所以留最長那個的位置，切換分頁籤時其他按鈕才不會忽然多字或少字。
 */
export function toolbarLabels(
  width: number,
  textWidths: Record<ToolbarItem, number>,
  countWidth: number,
): Set<ToolbarItem> {
  const shown = new Set<ToolbarItem>();
  const selected = LABEL_GAP + Math.max(...SIDEBAR_VIEWS.map((v) => textWidths[v]));
  let used = TOOLBAR_ICONS_WIDTH;
  for (const step of LABEL_STEPS) {
    for (const item of step) used += LABEL_GAP + textWidths[item];
    if (used + (step === SIDEBAR_VIEWS ? countWidth : selected) > width) break;
    for (const item of step) shown.add(item);
  }
  return shown;
}

/** 解析存在 localStorage 的寬度；壞掉或小於舊版下限就退回預設（null），舊下限到新下限之間的拉到新下限。 */
export function parseSidebarWidth(raw: string | null): number | null {
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < LEGACY_MIN_WIDTH) return null;
  return Math.max(SIDEBAR_MIN_WIDTH, Math.round(n));
}
