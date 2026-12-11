import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { AGENTS, type AgentId } from "../lib/agents";
import { t } from "../lib/i18n";
import { relativeTime } from "../lib/recap";
import { nextOpenReply, type Reply, replyExcerpt } from "../lib/replies";
import { MarkdownView } from "./MarkdownView";

const TIME_TICK_MS = 60 * 1000;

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
  const prevPath = useRef(path);
  const latestId = useRef<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: signal 只用來觸發重新讀檔
  useEffect(() => {
    let alive = true;
    if (prevPath.current !== path) {
      prevPath.current = path;
      latestId.current = null;
      setReplies(undefined);
      setOpen(null);
    }
    void invoke<Reply[]>("replies_list", { path })
      .catch(() => [])
      .then((list) => {
        if (!alive) return;
        const prevLatest = latestId.current;
        latestId.current = list[0]?.id ?? null;
        setReplies(list);
        setNow(Date.now());
        setOpen((prevOpen) => nextOpenReply(prevOpen, prevLatest, list));
      });
    return () => {
      alive = false;
    };
  }, [path, signal]);

  const hasReplies = (replies?.length ?? 0) > 0;
  useEffect(() => {
    if (!hasReplies) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, TIME_TICK_MS);
    return () => window.clearInterval(timer);
  }, [hasReplies]);

  const excerpts = useMemo(
    () => (replies ? Object.fromEntries(replies.map((r) => [r.id, replyExcerpt(r.text)])) : {}),
    [replies],
  );

  if (replies === undefined) return null;
  if (replies.length === 0) {
    return <p className="px-3 py-2 text-deck-muted">{t("reply.empty")}</p>;
  }
  return (
    <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 py-1.5">
      {replies.map((r) => {
        const expanded = open === r.id;
        return (
          <li key={r.id} className="min-w-0 rounded-md border border-deck-border/60">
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
                <span className="mt-0.5 line-clamp-2 text-deck-text">{excerpts[r.id]}</span>
              )}
            </button>
            {expanded && (
              <div className="min-w-0 border-t border-deck-border/60 px-2.5 py-2 select-text">
                <MarkdownView content={r.text} light={light} />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
