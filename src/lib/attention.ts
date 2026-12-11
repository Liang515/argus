import type { ClaudeStatus } from "./status";
import type { Tab } from "./tabs";

/** 同一個分頁兩次系統通知之間的最短間隔，避免確認畫面重繪時連續跳通知。 */
export const ATTENTION_COOLDOWN_MS = 15_000;

/**
 * 需要使用者留意（等待確認）的分頁數，用來更新 Dock 紅點數字與視窗標題。
 * 視窗在前景時不把正在看的分頁算進去（你正盯著它）；切去別的 App 時全部分頁都算。
 */
export function pendingAttentionCount(
  tabs: Pick<Tab, "id">[],
  statuses: Record<string, ClaudeStatus>,
  activeId: string | null,
  focused: boolean,
): number {
  let count = 0;
  for (const tab of tabs) {
    if (statuses[tab.id] !== "needs-input") continue;
    if (focused && tab.id === activeId) continue;
    count++;
  }
  return count;
}

/** 視窗標題：有未處理的等待確認分頁時在前面加上數字，Windows 工作列與 ⌘Tab 都看得到。 */
export function windowTitle(pendingCount: number): string {
  return pendingCount > 0 ? `(${pendingCount}) Argus` : "Argus";
}

/**
 * 某分頁剛進入 `needs-input` 時要不要發系統通知與要求系統提醒（Dock 彈跳／工作列閃爍）：
 * 只有在「視窗不在前景」且「剛從非 needs-input 切換過來」且「超過冷卻時間」才通知。
 */
export function shouldNotifyTransition(
  prev: ClaudeStatus,
  next: ClaudeStatus,
  focused: boolean,
  lastNotifiedAt: number | undefined,
  now: number,
): boolean {
  if (focused) return false;
  if (prev === "needs-input" || next !== "needs-input") return false;
  return lastNotifiedAt === undefined || now - lastNotifiedAt >= ATTENTION_COOLDOWN_MS;
}
