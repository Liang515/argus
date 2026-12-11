/**
 * 撞檔警示：同一個檔案在短時間內被兩個分頁的 agent 都改過，就在兩個分頁上提醒。
 * 只看 activity 裡的修改／寫入（完整路徑），所以用 shell 指令改的檔案和沒有 activity hook 的 Codex 偵測不到。
 */
import type { ActivityState } from "./activity";

/** 兩邊的修改都在這段時間內才算撞檔，超過就自動熄。 */
export const COLLISION_WINDOW_MS = 15 * 60 * 1000;

export interface Collision {
  /** 被兩邊改過的檔案（完整路徑） */
  path: string;
  /** 也改了這個檔案的其他分頁 */
  others: string[];
}

/** Windows 路徑不分大小寫、斜線方向不一；macOS 原樣比對。 */
export function normalizePath(path: string): string {
  if (/^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\")) {
    return path.replace(/\\/g, "/").toLowerCase();
  }
  return path;
}

/** 去掉專案根目錄前綴以顯示相對路徑；Windows 上一樣忽略斜線方向與大小寫。 */
export function relativeCollisionPath(filePath: string, basePath: string): string {
  const prefix = `${normalizePath(basePath).replace(/\/+$/, "")}/`;
  const normFile = normalizePath(filePath);
  if (!normFile.startsWith(prefix)) return filePath;
  return normFile.length === filePath.length
    ? filePath.slice(prefix.length)
    : normFile.slice(prefix.length);
}

/** 每個分頁最近改過的檔案：正規化路徑 → 顯示用的原始路徑。失敗的修改不算。 */
function recentEdits(state: ActivityState, since: number): Map<string, string> {
  const edits = new Map<string, string>();
  for (const it of state.items) {
    if (it.at < since || !it.path || it.status === "fail") continue;
    if (it.kind !== "edit" && it.kind !== "write") continue;
    edits.set(normalizePath(it.path), it.path);
  }
  return edits;
}

/** 找出各分頁的撞檔；沒有撞檔的分頁不會出現在結果裡。 */
export function findCollisions(
  activities: Record<string, ActivityState>,
  now: number,
  windowMs = COLLISION_WINDOW_MS,
): Record<string, Collision[]> {
  const since = now - windowMs;
  const byPath = new Map<string, { path: string; tabs: string[] }>();
  for (const [tabId, state] of Object.entries(activities)) {
    for (const [key, path] of recentEdits(state, since)) {
      const entry = byPath.get(key);
      if (entry) entry.tabs.push(tabId);
      else byPath.set(key, { path, tabs: [tabId] });
    }
  }
  const result: Record<string, Collision[]> = {};
  for (const { path, tabs } of byPath.values()) {
    if (tabs.length < 2) continue;
    for (const tabId of tabs) {
      const others = tabs.filter((id) => id !== tabId);
      const list = result[tabId] ?? [];
      list.push({ path, others });
      result[tabId] = list;
    }
  }
  return result;
}
