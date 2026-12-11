import type { GitChange } from "./project";

export type DiffLineKind = "hunk" | "add" | "del" | "ctx";

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  oldLine?: number;
  newLine?: number;
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/**
 * 解析後端傳來的精簡 unified diff（從 `@@` 開始）：
 * 分出 hunk 標頭、新增、刪除、上下文，並算好新舊行號（點擊開編輯器時可跳到改動行）。
 */
export function parseUnifiedDiff(content: string): DiffLine[] {
  if (!content) return [];
  const out: DiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  for (const raw of content.split("\n")) {
    const hunk = HUNK_RE.exec(raw);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      out.push({ kind: "hunk", text: raw });
      continue;
    }
    if (raw.startsWith("+")) {
      out.push({ kind: "add", text: raw, newLine });
      newLine++;
    } else if (raw.startsWith("-")) {
      out.push({ kind: "del", text: raw, oldLine });
      oldLine++;
    } else if (raw.startsWith("\\")) {
      // "\ No newline at end of file"：不計行號
      out.push({ kind: "ctx", text: raw });
    } else {
      out.push({ kind: "ctx", text: raw, oldLine, newLine });
      oldLine++;
      newLine++;
    }
  }
  return out;
}

/** 找出 diff 裡第一個有新行號的改動位置，讓「用編輯器打開」直接捲過去。 */
export function firstChangedLine(lines: DiffLine[]): number | undefined {
  const added = lines.find((l) => l.kind === "add" && l.newLine !== undefined);
  if (added?.newLine) return added.newLine;
  const ctxAfterDel = lines.find((l) => l.newLine !== undefined && l.newLine > 0);
  return ctxAfterDel?.newLine;
}

/** 整份變更清單的總增刪行數（只加總有統計數字的文字檔）。 */
export function diffStatsSummary(changes: GitChange[]): { added: number; deleted: number } {
  let added = 0;
  let deleted = 0;
  for (const c of changes) {
    if (typeof c.added === "number") added += c.added;
    if (typeof c.deleted === "number") deleted += c.deleted;
  }
  return { added, deleted };
}
