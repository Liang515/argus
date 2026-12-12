/**
 * 分頁互審（做法 C）：把某一則回覆存成系統暫存檔，切到另一個分頁並把指令＋路徑填進輸入框（不按 Enter）。
 * 每次傳送都一樣是「請審查這份回覆」：B 審完 A，再把 B 的回覆送回 A 也是請 A 審查，來回幾次都同一套。
 * 這裡放純函式：候選分頁排序、提示詞組裝、以及「先啟動 agent 再填入」的判斷。
 */
import { type AgentId, isAgentId, preferredAgent } from "./agents";
import { normalizePath } from "./collision";
import { t } from "./i18n";
import type { ClaudeStatus } from "./status";
import type { Tab } from "./tabs";

/** 送去審查的目的地：既有分頁，或開一個同資料夾的新分頁並啟動指定 agent。 */
export type ReviewDestination = { kind: "tab"; tabId: string } | { kind: "new"; agent: AgentId };

/**
 * 能「先啟動再填入」的 agent：啟動後要有就緒訊號（燈號變待命）才知道何時能填。
 * Claude 靠 SessionStart hook、agy 靠畫面偵測；Codex 剛啟動沒有訊號，不列入。
 */
const LAUNCHABLE: readonly AgentId[] = ["claude", "agy"];

export function canLaunchForReview(agent: AgentId): boolean {
  return LAUNCHABLE.includes(agent);
}

/** 審查選單「開新分頁用 X 審查」要列出的 agent（有安裝且能判斷就緒）。 */
export function reviewLaunchAgents(installed: AgentId[]): AgentId[] {
  return installed.filter(canLaunchForReview);
}

/** 啟動 agent 後等待填入的審查指令；超過期限還沒就緒就放棄，不在之後突然填入。 */
export interface PendingReview {
  prompt: string;
  agent: AgentId;
  expiresAt: number;
}

/** 等待 agent 就緒的上限：agy 第一次開可能要登入，抓寬一點。 */
export const PENDING_REVIEW_TTL_MS = 90 * 1000;

/**
 * 分頁燈號變化時判斷等待中的審查指令該怎麼處理：
 * - fill：目標 agent 亮起待命燈，可以填入
 * - drop：已過期，放棄
 * - wait：還在啟動中（剛啟動時燈號仍是 off，所以 off 不能當成放棄）
 */
export function pendingReviewStep(
  pending: PendingReview,
  status: ClaudeStatus,
  agent: AgentId,
  now: number,
): "fill" | "drop" | "wait" {
  if (now > pending.expiresAt) return "drop";
  if (status === "idle" && agent === pending.agent) return "fill";
  return "wait";
}

export interface ReviewTarget {
  tab: Tab;
  label: string;
  status: ClaudeStatus;
  agent: AgentId;
  /** 燈號 off（沒有執行中的 agent）：點了會先啟動 agent，就緒後再填入 */
  offline: boolean;
  /** off 且預設 agent 無法判斷就緒（Codex）時停用 */
  disabled: boolean;
}

/**
 * 列出可送去審查的其他分頁：只列同專案（同資料夾，Windows 上忽略斜線與大小寫），
 * 審查幾乎都在同專案內進行，其他專案的分頁不列出。
 * 有啟動 agent 的排在 off 前面，其餘維持分頁列原本順序。
 * off 的分頁標示成它的預設 agent（點了會啟動它）。
 */
export function rankReviewTargets(
  tabs: Tab[],
  current: Tab,
  labels: Record<string, string>,
  statuses: Record<string, ClaudeStatus>,
  runningAgents: Record<string, AgentId>,
  installed: AgentId[],
): ReviewTarget[] {
  const currentPath = normalizePath(current.path).replace(/\/+$/, "");
  const samePath = (tab: Tab) => normalizePath(tab.path).replace(/\/+$/, "") === currentPath;
  const items = tabs
    .filter((tab) => tab.id !== current.id && samePath(tab))
    .map((tab, index) => {
      const status = statuses[tab.id] ?? "off";
      const offline = status === "off";
      const agent: AgentId = offline
        ? preferredAgent(tab.agent, installed)
        : (runningAgents[tab.id] ?? (isAgentId(tab.agent) ? tab.agent : "claude"));
      return {
        index,
        target: {
          tab,
          label: labels[tab.id] ?? tab.path,
          status,
          agent,
          offline,
          disabled: offline && !canLaunchForReview(agent),
        } satisfies ReviewTarget,
      };
    });

  items.sort((a, b) => {
    if (a.target.offline !== b.target.offline) return a.target.offline ? 1 : -1;
    return a.index - b.index;
  });

  return items.map((x) => x.target);
}

/**
 * 組成要填進目標分頁輸入框的單行指令（不帶換行，讓使用者確認後自己按 Enter）。
 * 路徑含空白時用雙引號包起，macOS 與 Windows 路徑（含反斜線）都能原樣保留。
 */
export function reviewPrompt(filePath: string): string {
  const clean = filePath.replace(/[\r\n]+/g, "");
  const path = /\s/.test(clean) ? `"${clean}"` : clean;
  return t("reply.reviewPrompt", { path });
}
