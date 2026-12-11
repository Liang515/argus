/** 側欄「回覆」：agent 每輪做完時對使用者說的話（後端 replies.rs 存檔）。 */

export interface Reply {
  id: string;
  /** 存檔時間（毫秒） */
  at: number;
  agent: string;
  session?: string;
  /** 完整回覆（Markdown） */
  text: string;
}

/**
 * 列表上顯示的摘錄：去掉 Markdown 語法、程式碼區塊和表格，留下讀得懂的純文字。
 * 長度交給 CSS 的行數截斷，這裡不切字數，所以不會切在句子中間。
 */
export function replyExcerpt(text: string): string {
  const lines: string[] = [];
  let inFence = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || line === "") continue;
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
    if (plain) lines.push(plain);
  }
  return lines.join(" ");
}
