/**
 * 分頁互審（做法 C）：把某一則回覆存成系統暫存檔，交給另一個分頁審查。
 * 每次傳送都一樣是「請審查這份回覆」：B 審完 A，再把 B 的回覆送回 A 也是請 A 審查，來回幾次都同一套。
 * 這裡放純函式：候選分頁排序、提示詞組裝與 Codex 啟動命令。
 */
import { AGENTS, type AgentId, isAgentId, preferredAgent } from "./agents";
import { normalizePath } from "./collision";
import { t } from "./i18n";
import type { ClaudeStatus } from "./status";
import type { Tab } from "./tabs";

/** 審查被擋下、但不是暫存檔出錯（例如目標分頁前景有其他程式）：訊息原樣顯示給使用者。 */
export class ReviewBlockedError extends Error {}

/** 送去審查失敗時要顯示的文字：被擋下就只顯示原因，其他錯誤才套「無法建立審查暫存檔」。 */
export function reviewErrorText(err: unknown, failed: (err: unknown) => string): string {
  return err instanceof ReviewBlockedError ? err.message : failed(err);
}

/**
 * 送去「既有分頁」審查時，依該分頁目前燈號、前景是否忙碌與前景偵測到的 agent 決定動作：
 * - paste：直接把審查指令貼進輸入框（已亮燈，或雖未亮燈但確認前景就是互動中的已知 agent）
 * - launch：分頁閒置在 shell，先啟動預設 agent
 * - blocked：前景有其他非 agent 程式（例如 vim），不打斷它
 */
export function existingTabReviewAction(
  status: ClaudeStatus,
  busy: boolean,
  foregroundAgent: AgentId | null,
): "paste" | "launch" | "blocked" {
  if (status !== "off") return "paste";
  if (!busy) return "launch";
  return foregroundAgent ? "paste" : "blocked";
}

/** 送去審查的目的地：既有分頁，或開一個同資料夾的新分頁並啟動指定 agent。 */
export type ReviewDestination = { kind: "tab"; tabId: string } | { kind: "new"; agent: AgentId };

/**
 * 可用來審查的 agent。Claude 與 agy 等就緒燈號後填入；Codex 用 CLI 初始提示詞啟動審查，
 * 避免猜 Codex TUI 何時完成啟動。
 */
const LAUNCHABLE: readonly AgentId[] = ["claude", "agy", "codex"];

export function canLaunchForReview(agent: AgentId): boolean {
  return LAUNCHABLE.includes(agent);
}

/** 審查選單「開新分頁用 X 審查」要列出的 agent（有安裝且能安全啟動審查）。 */
export function reviewLaunchAgents(installed: AgentId[]): AgentId[] {
  return installed.filter(canLaunchForReview);
}

/** Codex 的 CLI 初始提示詞會直接開始一輪；依目前終端機 shell 引號規則包住完整提示詞。 */
export function reviewLaunchCommand(agent: AgentId, filePath: string, windows: boolean): string {
  if (agent !== "codex") return AGENTS[agent].start;
  // PowerShell 5.1 傳給外部程式時不會跳脫參數內嵌的雙引號，因此 Windows 不額外替路徑加雙引號
  const prompt = reviewPrompt(filePath, !windows);
  const quoted = windows ? `'${prompt.replace(/'/g, "''")}'` : `'${prompt.replace(/'/g, "'\\''")}'`;
  return `${AGENTS.codex.start} ${quoted}`;
}

/**
 * 針對某則回覆調整「開新分頁」的審查 agent 順序：三種都列（不依回覆來源隱藏，
 * 分頁中途換 agent 時才不會讓選項看似消失），只把寫這則回覆的 agent 排到最後。
 * 同一個 agent 開新分頁是乾淨的上下文，仍可做獨立重審，只是優先推薦其他 agent。
 */
export function reviewLaunchAgentsForReply(agents: AgentId[], replyAgent?: string): AgentId[] {
  if (!isAgentId(replyAgent)) return agents;
  return [
    ...agents.filter((agent) => agent !== replyAgent),
    ...agents.filter((agent) => agent === replyAgent),
  ];
}

/**
 * 審查選單的分頁清單。版面固定，方便靠肌肉記憶點選：
 * 目前分頁（只要不是寫這則回覆的分頁）永遠列第一，其他同專案分頁照 `orderReviewTargetsForReply` 接在後面。
 * 寫這則回覆的原分頁一律排除。
 */
export function reviewMenuTabs(
  targets: ReviewTarget[],
  current: ReviewTarget | undefined,
  sourceTab?: string,
  replyAgent?: string,
): { current?: ReviewTarget; others: ReviewTarget[] } {
  return {
    current: current && excludeSourceTab([current], sourceTab)[0],
    others: orderReviewTargetsForReply(excludeSourceTab(targets, sourceTab), replyAgent),
  };
}

/**
 * 針對某則回覆調整既有分頁順序：維持「有 agent 在跑優先於 off」與分頁列順序，
 * 在同群組內把不同於回覆來源 agent 的分頁排前面，避免首選又指回原本寫這則回覆的 agent。
 */
export function orderReviewTargetsForReply(
  targets: ReviewTarget[],
  replyAgent?: string,
): ReviewTarget[] {
  if (!isAgentId(replyAgent)) return targets;
  return targets
    .map((target, index) => ({ target, index }))
    .sort((a, b) => {
      if (a.target.offline !== b.target.offline) return a.target.offline ? 1 : -1;
      const aSame = a.target.agent === replyAgent;
      const bSame = b.target.agent === replyAgent;
      if (aSame !== bSame) return aSame ? 1 : -1;
      return a.index - b.index;
    })
    .map((x) => x.target);
}

/**
 * 排除寫這則回覆的原分頁：它記得自己當初的想法，請它審查幾乎只會替自己背書。
 * 舊版存的回覆沒有分頁 id，就全部保留。
 */
export function excludeSourceTab<T extends { tab: Tab }>(targets: T[], sourceTab?: string): T[] {
  if (!sourceTab) return targets;
  return targets.filter((target) => target.tab.id !== sourceTab);
}

/** 審查目的地的 agent 是否和寫這則回覆的相同（選單上加「同 AI」小字提醒，但不隱藏）。 */
export function isSameAgentAsReply(agent: AgentId, replyAgent?: string): boolean {
  return isAgentId(replyAgent) && agent === replyAgent;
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
  /** 燈號 off（沒有執行中的 agent）：點了會依 agent 啟動審查 */
  offline: boolean;
  /** off 且無法安排啟動審查時停用 */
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
    .map((tab, index) => ({
      index,
      target: toReviewTarget(tab, labels, statuses, runningAgents, installed),
    }));

  items.sort((a, b) => {
    if (a.target.offline !== b.target.offline) return a.target.offline ? 1 : -1;
    return a.index - b.index;
  });

  return items.map((x) => x.target);
}

/**
 * 目前分頁本身也能當審查目的地：回覆面板列的是整個專案的回覆，
 * 使用者可能在別的分頁問完，切回審查用的分頁後直接在這裡請它審查。
 */
export function currentReviewTarget(
  current: Tab,
  labels: Record<string, string>,
  statuses: Record<string, ClaudeStatus>,
  runningAgents: Record<string, AgentId>,
  installed: AgentId[],
): ReviewTarget {
  return toReviewTarget(current, labels, statuses, runningAgents, installed);
}

function toReviewTarget(
  tab: Tab,
  labels: Record<string, string>,
  statuses: Record<string, ClaudeStatus>,
  runningAgents: Record<string, AgentId>,
  installed: AgentId[],
): ReviewTarget {
  const status = statuses[tab.id] ?? "off";
  const offline = status === "off";
  const agent: AgentId = offline
    ? preferredAgent(tab.agent, installed)
    : (runningAgents[tab.id] ?? (isAgentId(tab.agent) ? tab.agent : "claude"));
  return {
    tab,
    label: labels[tab.id] ?? tab.path,
    status,
    agent,
    offline,
    disabled: offline && !canLaunchForReview(agent),
  };
}

/**
 * 組成要填進目標分頁輸入框的單行指令（不帶換行，讓使用者確認後自己按 Enter）。
 * `quoteSpaces` 為真時，路徑含空白會用雙引號包起，macOS 與 Windows 路徑都能原樣保留。
 */
export function reviewPrompt(filePath: string, quoteSpaces = true): string {
  const clean = filePath.replace(/[\r\n]+/g, "");
  const path = quoteSpaces && /\s/.test(clean) ? `"${clean}"` : clean;
  return t("reply.reviewPrompt", { path });
}
