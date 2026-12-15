import type { ClaudeStatus } from "./status";

/**
 * 交接流程：使用者送出交接指令（自己打或從 ⌘K）→ 等 agent 寫完 HANDOFF.md → 使用者確認後才清掉對話。
 * - writing：agent 正在寫
 * - confirm：agent 做完了，等使用者按「清除對話」或取消
 */
export type HandoffPhase = "writing" | "confirm";

/**
 * 交接前面可以有的贅詞（應答、客氣話、動詞），幾個、什麼順序都行：「好，請幫我更新一下 HANDOFF」。
 * 只求涵蓋常見說法，不必為少見的講法一直加詞：漏認時打 `/handoff` 就好。
 */
const FILLER = String.raw`(?:(?:ok|okay|please|update|write|the)\b|好的|好|嗯|那|可以|沒問題|行|幫我|幫忙|麻煩你|麻煩|請|來|更新|寫|做|整理|一下|一份|個)[\s,，、。.!！~～]*`;
const HANDOFF_PROMPT = new RegExp(
  String.raw`^\s*(?:${FILLER})*(?:\/handoff\b|交接|hand ?off\b)`,
  "i",
);

/**
 * 送出的訊息是不是交接指令：`/handoff`、「交接…」或「handoff…」開頭，
 * 前面可以先有 FILLER 裡的贅詞（「ok 交接」「更新 HANDOFF」）。
 * 誤判（例如問「交接規則怎麼加」）只會多一個「清除對話」選項，不按就沒事。
 */
export function isHandoffPrompt(text: string): boolean {
  return HANDOFF_PROMPT.test(text);
}

/**
 * 依 agent 的狀態推進交接流程，回傳 null 代表結束（agent 關掉，或確認前使用者又繼續對話）。
 * 寫到一半冒出權限詢問也只是繼續等：清除一定要使用者自己按，不會打進確認框。
 */
export function handoffNext(phase: HandoffPhase, status: ClaudeStatus): HandoffPhase | null {
  if (status === "off") return null;
  const working = status === "running" || status === "needs-input";
  if (phase === "writing") return working ? "writing" : "confirm";
  return working ? null : "confirm";
}
