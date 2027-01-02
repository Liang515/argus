/** 側欄「對話」：使用者每輪說的話，和 agent 做完時的回覆（後端 replies.rs 存檔）。 */

export interface Reply {
  id: string;
  /** 存檔時間（毫秒） */
  at: number;
  agent: string;
  session?: string;
  /** 寫這則回覆的分頁 id；送去審查時不列出原分頁（舊版存的回覆沒有這個欄位） */
  tab?: string;
  /** 使用者這一輪說的話（舊版存的、背景工作通知引發的回覆沒有） */
  prompt?: string;
  /** 完整回覆（Markdown） */
  text: string;
}

/** 每個專案（路徑）看到第幾則新回覆；和收到的次數不同，側欄「對話」就亮綠點。重開 Argus 就重新算。 */
export type SeenReplies = Record<string, number>;

/** 這個專案有沒有還沒看的新回覆。 */
export function hasUnseenReply(seen: SeenReplies, path: string, signal: number): boolean {
  return (seen[path] ?? 0) !== signal;
}

/** 使用者看了這個專案的「對話」；沒有變化時回傳原物件。 */
export function markSeen(seen: SeenReplies, path: string, signal: number): SeenReplies {
  return hasUnseenReply(seen, path, signal) ? { ...seen, [path]: signal } : seen;
}

/** 摘錄最多保留幾個字元（側欄最寬 420px 的兩行截斷遠小於這個量，避免把 64KB 塞進 DOM）。 */
const MAX_EXCERPT_CHARS = 240;

/**
 * 列表上顯示的摘錄：去掉 Markdown 語法、程式碼區塊和表格，留下讀得懂的純文字。
 * 超過上限就提前停，避免對 64KB 長回覆全文跑 regex 或把數萬字塞進收合後的 DOM。
 */
export function replyExcerpt(text: string): string {
  const lines: string[] = [];
  let total = 0;
  let inFence = false;
  let fallbackCode = "";
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      if (!fallbackCode && line) fallbackCode = line;
      continue;
    }
    if (line === "") continue;
    // 表格的分隔列與水平線
    if (/^\|?[\s:|-]+\|?$/.test(line) && line.includes("-")) continue;
    if (/^([-*_])\1{2,}$/.test(line)) continue;
    const plain = line
      .replace(/^#{1,6}\s+/, "")
      .replace(/^>\s?/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+\.\s+/, "")
      .replace(/^\|(.*)\|$/, "$1")
      .replace(/\s*\|\s*/g, " · ")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/\*\*(.+?)\*\*/g, "$1")
      // 斜體只認 *文字*：_ 常出現在檔名、變數名裡
      .replace(/\*(\S(?:.*?\S)?)\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .trim();
    if (!plain) continue;
    lines.push(plain);
    total += plain.length + 1;
    if (total >= MAX_EXCERPT_CHARS) break;
  }
  const joined = lines.length > 0 ? lines.join(" ") : fallbackCode;
  if (joined.length <= MAX_EXCERPT_CHARS) return joined;
  return Array.from(joined).slice(0, MAX_EXCERPT_CHARS).join("");
}

/**
 * 重讀清單後決定要展開哪一則：
 * - 初次載入（或原本是空的）：展開最新一則。
 * - 有新回覆且使用者原本就在看上一則最新回覆：自動切到新的最新一則。
 * - 使用者正在看較早的回覆或已手動收合：維持現狀，不打斷閱讀。
 */
export function nextOpenReply(
  prevOpen: string | null,
  prevLatest: string | null,
  nextList: Pick<Reply, "id">[],
): string | null {
  const nextLatest = nextList[0]?.id ?? null;
  if (nextLatest === null) return null;
  if (prevLatest === null) return nextLatest;
  if (nextLatest !== prevLatest && prevOpen === prevLatest) return nextLatest;
  if (prevOpen !== null && nextList.some((r) => r.id === prevOpen)) return prevOpen;
  return null;
}
