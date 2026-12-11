import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { AGENTS, type AgentId } from "../lib/agents";
import { t } from "../lib/i18n";
import { relativeTime } from "../lib/recap";
import { type Reply, replyExcerpt } from "../lib/replies";
import { MarkdownView } from "./MarkdownView";

function agentLabel(agent: string): string {
  return AGENTS[agent as AgentId]?.label ?? agent;
}

/** 側欄「回覆」：這個專案 agent 每輪做完時說的話，新的在上；最新一則預設展開。 */
export function ReplyPanel({
  path,
  signal,
  light,
}: {
  path: string;
  /** 有新回覆時會變，重新讀檔 */
  signal: number;
  light: boolean;
}) {
  // undefined：載入中
  const [replies, setReplies] = useState<Reply[] | undefined>(undefined);
  const [open, setOpen] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);

  // biome-ignore lint/correctness/useExhaustiveDependencies: signal 只用來觸發重新讀檔
  useEffect(() => {
    let alive = true;
    void invoke<Reply[]>("replies_list", { path })
      .catch(() => [])
      .then((list) => {
        if (!alive) return;
        setReplies(list);
        setNow(Date.now());
        // 有新回覆就展開最新那則
        setOpen(list[0]?.id ?? null);
      });
    return () => {
      alive = false;
    };
  }, [path, signal]);

  if (replies === undefined) return null;
  if (replies.length === 0) {
    return <p className="px-3 py-2 text-deck-muted">{t("reply.empty")}</p>;
  }
  return (
    <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 py-1.5">
      {replies.map((r) => {
        const expanded = open === r.id;
        return (
          <li key={r.id} className="rounded-md border border-deck-border/60">
            <button
              type="button"
              onClick={() => setOpen(expanded ? null : r.id)}
              aria-expanded={expanded}
              title={t(expanded ? "act.collapse" : "act.expand")}
              className="block w-full rounded-md px-2.5 py-1.5 text-left hover:bg-deck-hover"
            >
              <span className="flex items-center justify-between text-[11px] text-deck-muted">
                <span>{agentLabel(r.agent)}</span>
                <span title={new Date(r.at).toLocaleString()}>{relativeTime(r.at, now)}</span>
              </span>
              {!expanded && (
                <span className="mt-0.5 line-clamp-2 text-deck-text">{replyExcerpt(r.text)}</span>
              )}
            </button>
            {expanded && (
              <div className="border-t border-deck-border/60 px-2.5 py-2 select-text">
                <MarkdownView content={r.text} light={light} />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
