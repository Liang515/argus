import { AGENTS, type AgentId, isAgentId } from "./agents";
import { type MessageKey, t } from "./i18n";

/** 分頁裡 Claude Code 的狀態。off：沒有在跑 claude。 */
export type ClaudeStatus = "off" | "idle" | "running" | "needs-input" | "done";

/** hook 用的私有 OSC 編號（`ESC ] 7777 ; argus ; <status> BEL`）。 */
export const DECK_OSC = 7777;

const STATUSES: readonly ClaudeStatus[] = ["off", "idle", "running", "needs-input", "done"];

/** 解析 OSC 7777（xterm 傳進來的是編號之後的部分）：`argus;<狀態>[;<agent>]`，沒寫 agent 就是 Claude。 */
export function parseArgusOsc(data: string): { status: ClaudeStatus; agent: AgentId } | null {
  const [tag, status, agent] = data.split(";");
  if (tag !== "argus") return null;
  if (!(STATUSES as readonly string[]).includes(status)) return null;
  return { status: status as ClaudeStatus, agent: isAgentId(agent) ? agent : "claude" };
}

/**
 * 輪到使用者、但背景還有工作在跑時的說明；其他情況回傳 null。
 * 執行中或等你確認時主燈已經說明狀況，不再疊加。
 */
export function backgroundLabel(
  status: ClaudeStatus,
  background: readonly string[] | undefined,
): string | null {
  if (!background?.length || (status !== "done" && status !== "idle")) return null;
  return t("status.background", { tasks: background.join("\n") });
}

/**
 * 燈號改變後還要不要留著上一輪回報的背景工作。只有 Claude 和 agy 會回報，所以 agent 離開（off）
 * 或分頁換成別的 agent（Claude 當掉後直接開 Codex，不會經過 off）就清掉。
 * agy 的 idle 只在新對話開始時出現，那時還沒有自己的背景工作，留著的是前一個 agent 的。
 */
export function keepsBackground(status: ClaudeStatus, agent: AgentId): boolean {
  if (agent === "agy") return status !== "off" && status !== "idle";
  return status !== "off" && agent === "claude";
}

/** Codex（0.180 實測）自己送的狀態 OSC：`ESC ] 7501 ; state=<狀態>:app=codex[:kind=permission] ST`。 */
export const CODEX_STATE_OSC = 7501;

const CODEX_STATES: ReadonlyMap<string, ClaudeStatus> = new Map([
  ["idle", "idle"],
  ["working", "running"],
  ["blocked", "needs-input"],
  ["done", "done"],
  ["clear", "off"],
]);

/** 解析 OSC 7501；別的程式送的或不認得的狀態回傳 null。clear 不帶 app。 */
export function parseCodexState(data: string): ClaudeStatus | null {
  const fields = new Map(
    data.split(":").map((field): [string, string] => {
      const eq = field.indexOf("=");
      return [field.slice(0, eq), field.slice(eq + 1)];
    }),
  );
  const state = fields.get("state") ?? "";
  const app = fields.get("app");
  if (app !== "codex" && !(state === "clear" && app === undefined)) return null;
  return CODEX_STATES.get(state) ?? null;
}

/**
 * 去掉跳脫序列。Claude 的 TUI 常用游標移動代替空白，所以換成空白再壓縮，
 * 否則「Do you want」可能變成「Doyouwant」。
 */
export function stripAnsi(text: string): string {
  return (
    text
      // biome-ignore lint/suspicious/noControlCharactersInRegex: 比對終端機跳脫序列
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g, " ")
      .replace(/\s+/g, " ")
  );
}

const PERMISSION_PROMPT =
  /Do you want to (?:proceed|make this edit|create|allow|run|overwrite)|Would you like to (?:run the following command|make the following edits|grant these permissions)|Do you trust the contents of this project|\[y\/N\]|\[Y\/n\]|\(y\/n\)/i;

/**
 * agy 的權限確認畫面：標題後接選單操作說明（`↑/↓ Navigate`）。agy 沒有「等待確認」的 hook 事件，
 * 只能看畫面；兩段都要出現才算，模型回覆裡剛好提到其中一段時不會誤判。
 */
const AGY_PERMISSION_PROMPT = /Requesting permission for:[\s\S]{0,3000}?↑\/↓ Navigate/;

/**
 * `claude --resume` 遇到已經在背景執行的對話時會拒絕，印出
 * `"…" is running in the background (ad697cee). … Run claude attach ad697cee to open it`。
 * 兩段都要出現、而且是同一個十六進位代碼才算：一般對話內容剛好提到其中一段時不會誤判。
 */
export function backgroundSessionId(plainText: string): string | null {
  const match =
    /is\s+running\s+in\s+the\s+background\s+\(([0-9a-f]{6,16})\)[\s\S]{0,400}?claude\s+attach\s+\1\b/i.exec(
      plainText,
    );
  return match ? match[1].toLowerCase() : null;
}

/** 備援偵測：沒有 hook 時（例如不是 zsh），從輸出文字判斷是否在等使用者確認。 */
export function looksLikePermissionPrompt(plainText: string): boolean {
  return PERMISSION_PROMPT.test(plainText);
}

/** agy 執行中時，從輸出文字判斷是否跳出了權限確認。 */
export function looksLikeAgyPermissionPrompt(plainText: string): boolean {
  return AGY_PERMISSION_PROMPT.test(plainText);
}

/**
 * agy 已登入並進到輸入畫面：狀態列的上下文用量（`│ ctx ░░ 0.0% (0k/1049k)`，
 * 窄視窗下會縮成 `ctx 0.0% 0k` 或 `ctx 420k/1M`）和輸入框模式提示
 * （寬視窗含 `shift+tab to cycle`，窄於約 70 欄會被截斷，只剩 `Auto mode:` 等前綴）都出現。
 * agy 的 SessionStart hook 要等第一則訊息才觸發，剛開時只能看畫面判斷。
 * 只看其中一段會誤判：Claude 的輸入框也有 `shift+tab to cycle`，登入／信任確認畫面也會先印出 `ctx`。
 * 寬視窗裡兩段之間可能夾著整排分隔線（`───…`），距離放寬到 1000 字元。
 */
const AGY_READY_CTX = /\bctx\s+(?:[░▒▓█]+\s+)?\d+(?:\.\d+)?(?:%|[kKmM]\b)/g;
const AGY_READY_HINT = /shift\+tab to cycle|\b(?:Auto|Accept-edits|Plan|Best-of-N|Default) mode:/g;
const AGY_READY_MAX_GAP = 1000;

export function looksLikeAgyReady(plainText: string): boolean {
  const ctxMatches = Array.from(plainText.matchAll(AGY_READY_CTX));
  if (ctxMatches.length === 0) return false;
  const hintMatches = Array.from(plainText.matchAll(AGY_READY_HINT));
  if (hintMatches.length === 0) return false;
  for (const c of ctxMatches) {
    const cStart = c.index;
    const cEnd = cStart + c[0].length;
    for (const h of hintMatches) {
      const hStart = h.index;
      const hEnd = hStart + h[0].length;
      const gap = cEnd <= hStart ? hStart - cEnd : hEnd <= cStart ? cStart - hEnd : 0;
      if (gap <= AGY_READY_MAX_GAP) return true;
    }
  }
  return false;
}

/** agy（1.6.4 實測）被 Esc 或 Ctrl+C 中斷時印的訊息；中斷不會觸發 Stop hook，只能看畫面。 */
export function looksLikeAgyInterrupted(plainText: string): boolean {
  return /⎿\s*Interrupted\b/.test(plainText);
}

/** 會中斷 agent 這一輪的按鍵：Esc、Ctrl+C。 */
export function isInterruptKey(data: string): boolean {
  return data === "\x1b" || data === "\x03";
}

/** 使用者在確認選單裡做了選擇（Enter、數字選項、Esc 取消）；上下鍵移動、Tab 修改指令不算。 */
export function isPromptAnswer(data: string): boolean {
  return data.includes("\r") || /^[1-9]$/.test(data) || data === "\x1b";
}

/** Codex／終端機確認提示的回應（Enter、數字選項、y/n、Esc）；上下鍵移動與 Tab 不算。 */
export function isCodexPromptAnswer(data: string): boolean {
  return isPromptAnswer(data) || /^[yn]$/i.test(data);
}

/**
 * 備援（沒有送 OSC 7501 的舊版 Codex）：提交新提示詞時，用鍵盤 Enter 將完成燈切回執行中。
 * 貼上的多行文字也含 \r，但還沒送出，不算。
 */
export function codexStatusAfterInput(status: ClaudeStatus, data: string): ClaudeStatus | null {
  return status === "done" && data.includes("\r") && !data.startsWith("\x1b[200~")
    ? "running"
    : null;
}

/**
 * Claude 亮紅燈時使用者按了鍵，燈號該變成什麼；null 代表還沒回答，維持紅燈。
 * Claude 沒有「已回答確認」的 hook，下一個事件要等指令跑完（PostToolUse）才來，
 * 指令跑很久時紅燈會一直亮著。Esc 會中斷這一輪，也不會再有 hook，所以回到待命。
 */
export function claudeStatusAfterKey(data: string): ClaudeStatus | null {
  if (!isPromptAnswer(data)) return null;
  return data === "\x1b" ? "idle" : "running";
}

const STATUS_TEXT: Record<Exclude<ClaudeStatus, "off">, MessageKey> = {
  idle: "status.idle",
  running: "status.running",
  "needs-input": "status.needsInput",
  done: "status.done",
};

/** 例如「Antigravity 執行中」「Claude 等待你確認」。 */
export function statusLabel(status: ClaudeStatus, agent: AgentId): string {
  return status === "off" ? "" : `${AGENTS[agent].label} ${t(STATUS_TEXT[status])}`;
}
