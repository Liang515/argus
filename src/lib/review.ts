/**
 * 分頁互審（做法 C）：把某一則回覆存成系統暫存檔，切到另一個分頁並把指令＋路徑填進輸入框（不按 Enter）。
 * 這裡放純函式：候選分頁排序、提示詞組裝、以及「送回原分頁」對應表的清理。
 */
import { type AgentId, isAgentId } from "./agents";
import { normalizePath } from "./collision";
import { t } from "./i18n";
import type { ClaudeStatus } from "./status";
import type { Tab } from "./tabs";

export type ReviewMode = "review" | "feedback";

export interface ReviewTarget {
  tab: Tab;
  label: string;
  status: ClaudeStatus;
  agent: AgentId;
  sameProject: boolean;
  /** 這個分頁曾把回覆送過來給目前分頁審查：排最前面，點擊後以「送回原分頁」提示詞送回 */
  isOrigin: boolean;
  /** 燈號 off（沒有執行中的 agent）時停用 */
  disabled: boolean;
}

/**
 * 列出可送去審查的其他分頁：
 * 1. 曾送回覆給目前分頁的原分頁（送回原分頁）排最前
 * 2. 同專案優先於其他專案（Windows 上忽略斜線與大小寫）
 * 3. 同組內有啟動 agent 的排在 off 前面，其餘維持分頁列原本順序
 */
export function rankReviewTargets(
  tabs: Tab[],
  current: Tab,
  labels: Record<string, string>,
  statuses: Record<string, ClaudeStatus>,
  runningAgents: Record<string, AgentId>,
  originTabId: string | null,
): ReviewTarget[] {
  const currentPath = normalizePath(current.path).replace(/\/+$/, "");
  const items = tabs
    .filter((tab) => tab.id !== current.id)
    .map((tab, index) => {
      const status = statuses[tab.id] ?? "off";
      const agent: AgentId = runningAgents[tab.id] ?? (isAgentId(tab.agent) ? tab.agent : "claude");
      const tabPath = normalizePath(tab.path).replace(/\/+$/, "");
      return {
        index,
        target: {
          tab,
          label: labels[tab.id] ?? tab.path,
          status,
          agent,
          sameProject: tabPath === currentPath,
          isOrigin: originTabId !== null && tab.id === originTabId,
          disabled: status === "off",
        } satisfies ReviewTarget,
      };
    });

  items.sort((a, b) => {
    if (a.target.isOrigin !== b.target.isOrigin) return a.target.isOrigin ? -1 : 1;
    if (a.target.sameProject !== b.target.sameProject) return a.target.sameProject ? -1 : 1;
    if (a.target.disabled !== b.target.disabled) return a.target.disabled ? 1 : -1;
    return a.index - b.index;
  });

  return items.map((x) => x.target);
}

/**
 * 組成要填進目標分頁輸入框的單行指令（不帶換行，讓使用者確認後自己按 Enter）。
 * 路徑含空白時用雙引號包起，macOS 與 Windows 路徑（含反斜線）都能原樣保留。
 */
export function reviewPrompt(filePath: string, mode: ReviewMode): string {
  const clean = filePath.replace(/[\r\n]+/g, "");
  const path = /\s/.test(clean) ? `"${clean}"` : clean;
  return t(mode === "feedback" ? "reply.feedbackPrompt" : "reply.reviewPrompt", { path });
}

/** 關掉某個分頁時，清掉以它為審查者或原分頁的紀錄，避免殘留失效 id。 */
export function pruneReviewOrigins(
  origins: Record<string, string>,
  closedId: string,
): Record<string, string> {
  let changed = false;
  const next: Record<string, string> = {};
  for (const [reviewer, origin] of Object.entries(origins)) {
    if (reviewer === closedId || origin === closedId) {
      changed = true;
      continue;
    }
    next[reviewer] = origin;
  }
  return changed ? next : origins;
}
