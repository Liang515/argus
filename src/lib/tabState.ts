/** 以分頁 id 為鍵的狀態怎麼更新。沒有變化時一律回傳原物件，React 才不會多畫一次。 */
import { type ActivityState, closeActivityTurn } from "./activity";
import { type HandoffPhase, handoffNext } from "./handoff";
import type { ClaudeStatus } from "./status";

/** 拿掉一個分頁的狀態（分頁關了，或流程結束）。 */
export function omitKey<T>(map: Record<string, T>, id: string): Record<string, T> {
  const { [id]: _gone, ...rest } = map;
  return rest;
}

/** 這一輪結束了：把分頁活動裡還沒收尾的項目收掉。 */
export function closeTabTurn(
  activities: Record<string, ActivityState>,
  id: string,
  endedAt: number,
): Record<string, ActivityState> {
  const current = activities[id];
  if (!current) return activities;
  const next = closeActivityTurn(current, endedAt);
  return next === current ? activities : { ...activities, [id]: next };
}

/** 分頁送出了交接指令。 */
export function beginHandoff(
  handoffs: Record<string, HandoffPhase>,
  id: string,
): Record<string, HandoffPhase> {
  return handoffs[id] === "writing" ? handoffs : { ...handoffs, [id]: "writing" };
}

/** 燈號變了：推進那個分頁的交接流程，結束就拿掉；沒在交接的分頁不受影響。 */
export function advanceHandoff(
  handoffs: Record<string, HandoffPhase>,
  id: string,
  status: ClaudeStatus,
): Record<string, HandoffPhase> {
  const current = handoffs[id];
  if (!current) return handoffs;
  const next = handoffNext(current, status);
  if (next === current) return handoffs;
  return next ? { ...handoffs, [id]: next } : omitKey(handoffs, id);
}
