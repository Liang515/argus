/**
 * 記在 localStorage 的介面偏好：配色、字體大小、側欄開關與寬度。
 * 讀不到或寫不進去（例如儲存空間被停用）時用預設值，不影響使用，只是下次不記得。
 */
import { parseFontSize } from "./fontSize";
import { isMac } from "./platform";
import { parseSidebarWidth } from "./sidebar";
import { isThemeId, type ThemeId } from "./themes";

const SIDEBAR_KEY = "argus.sidebar";
const SIDEBAR_WIDTH_KEY = "argus.sidebarWidth";
const THEME_KEY = "argus.theme";
const FONT_SIZE_KEY = "argus.fontSize";

export function loadFontSize(): number {
  try {
    return parseFontSize(localStorage.getItem(FONT_SIZE_KEY));
  } catch {
    return parseFontSize(null);
  }
}

export function loadThemePref(): ThemeId {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    // 「跟隨終端機」讀的是 macOS「終端機」App 的設定，其他平台沒有
    if (saved === "terminal-app" && !isMac) return "argus";
    return isThemeId(saved) ? saved : "argus";
  } catch {
    return "argus";
  }
}

export function loadSidebarPref(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_KEY) !== "closed";
  } catch {
    return true;
  }
}

export function loadSidebarWidth(): number | null {
  try {
    return parseSidebarWidth(localStorage.getItem(SIDEBAR_WIDTH_KEY));
  } catch {
    return null;
  }
}

/** null 代表清掉記住的值，回到預設。 */
function save(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // 無法寫入時只是下次不記得，不影響使用
  }
}

export const saveFontSize = (size: number) => save(FONT_SIZE_KEY, String(size));
export const saveThemePref = (id: ThemeId) => save(THEME_KEY, id);
export const saveSidebarPref = (open: boolean) => save(SIDEBAR_KEY, open ? "open" : "closed");
export const saveSidebarWidth = (width: number | null) =>
  save(SIDEBAR_WIDTH_KEY, width === null ? null : String(width));
