/**
 * 撞檔警示：兩個分頁的 agent 同時進行（工作區間重疊）且改了同一個檔案，就在兩個分頁上提醒。
 * 先後接力修改同一個檔不算撞檔。
 * 只看 activity 裡的修改／寫入（完整路徑），所以用 shell 指令改的檔案和沒有 activity hook 的 Codex 偵測不到。
 */
import type { ActivityState } from "./activity";

/** 撞檔警示保留時間：重疊修改的兩邊都在這段時間內才顯示，超過就自動熄。 */
export const COLLISION_WINDOW_MS = 15 * 60 * 1000;

export interface Collision {
  /** 被兩邊改過的檔案（完整路徑） */
  path: string;
  /** 也改了這個檔案的其他分頁 */
  others: string[];
}

interface EditSpan {
  start: number;
  end: number;
}

function overlaps(a: EditSpan, b: EditSpan): boolean {
  return a.start <= b.end && b.start <= a.end;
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

/** 每個分頁最近改過的檔案：正規化路徑 → 原始路徑與各次修改所屬輪次的工作區間。失敗的修改不算。 */
function recentEdits(
  state: ActivityState,
  since: number,
): Map<string, { path: string; spans: EditSpan[] }> {
  const edits = new Map<string, { path: string; spans: EditSpan[] }>();
  for (const it of state.items) {
    if (it.at < since || !it.path || it.status === "fail") continue;
    if (it.kind !== "edit" && it.kind !== "write") continue;
    const key = normalizePath(it.path);
    const span: EditSpan = {
      start: it.turnStart ?? it.at,
      end: it.turnEnd ?? Number.POSITIVE_INFINITY,
    };
    const entry = edits.get(key);
    if (entry) {
      entry.path = it.path;
      entry.spans.push(span);
    } else {
      edits.set(key, { path: it.path, spans: [span] });
    }
  }
  return edits;
}

/** 找出各分頁的撞檔；只有工作區間真的重疊的分頁會互相關聯，沒有撞檔的分頁不會出現。 */
export function findCollisions(
  activities: Record<string, ActivityState>,
  now: number,
  windowMs = COLLISION_WINDOW_MS,
): Record<string, Collision[]> {
  const since = now - windowMs;
  const byPath = new Map<string, { path: string; tabs: { tabId: string; spans: EditSpan[] }[] }>();
  for (const [tabId, state] of Object.entries(activities)) {
    for (const [key, { path, spans }] of recentEdits(state, since)) {
      const entry = byPath.get(key);
      if (entry) entry.tabs.push({ tabId, spans });
      else byPath.set(key, { path, tabs: [{ tabId, spans }] });
    }
  }
  const result: Record<string, Collision[]> = {};
  for (const { path, tabs } of byPath.values()) {
    if (tabs.length < 2) continue;
    for (const current of tabs) {
      const others = tabs
        .filter(
          (other) =>
            other.tabId !== current.tabId &&
            current.spans.some((a) => other.spans.some((b) => overlaps(a, b))),
        )
        .map((other) => other.tabId);
      if (others.length === 0) continue;
      const list = result[current.tabId] ?? [];
      list.push({ path, others });
      result[current.tabId] = list;
    }
  }
  return result;
}
