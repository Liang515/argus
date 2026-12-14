import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, CornerDownLeft, Plus, SendHorizontal } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { AGENTS, type AgentId } from "../lib/agents";
import { t, translateError } from "../lib/i18n";
import { relativeTime } from "../lib/recap";
import { nextOpenReply, type Reply, replyExcerpt } from "../lib/replies";
import {
  excludeSourceTab,
  isSameAgentAsReply,
  orderReviewTargetsForReply,
  preferCurrentReviewTarget,
  type ReviewDestination,
  type ReviewTarget,
  reviewErrorText,
  reviewLaunchAgentsForReply,
} from "../lib/review";
import { MarkdownView } from "./MarkdownView";
import { StatusDot } from "./TabBar";

const TIME_TICK_MS = 60 * 1000;
const MENU_WIDTH = 240;
const MENU_FLIP_HEIGHT = 220;

function agentLabel(agent: string): string {
  return AGENTS[agent as AgentId]?.label ?? agent;
}

/** 側欄「回覆」：這個專案 agent 每輪做完時說的話，新的在上；最新一則預設展開。 */
export function ReplyPanel({
  path,
  signal,
  light,
  reviewTargets,
  reviewCurrent,
  reviewNewAgents,
  onSendReview,
}: {
  path: string;
  /** 有新回覆時會變，重新讀檔 */
  signal: number;
  light: boolean;
  /** 可送去審查的同專案分頁（已排序，有 agent 在跑的在前） */
  reviewTargets: ReviewTarget[];
  /** 目前分頁本身：回覆是整個專案共用的，可能是別的分頁寫的，切回來就能直接請這個分頁審查 */
  reviewCurrent?: ReviewTarget;
  /** 能開新分頁來審查的 agent（有安裝且可啟動審查） */
  reviewNewAgents: AgentId[];
  onSendReview: (reply: Reply, dest: ReviewDestination) => Promise<void>;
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
                <div className="mb-2 flex items-center justify-between gap-2 select-none">
                  <ReviewMenuButton
                    reply={r}
                    targets={orderReviewTargetsForReply(
                      excludeSourceTab(reviewTargets, r.tab),
                      r.agent,
                    )}
                    current={reviewCurrent && excludeSourceTab([reviewCurrent], r.tab)[0]}
                    skippedSource={
                      !!r.tab &&
                      [...reviewTargets, ...(reviewCurrent ? [reviewCurrent] : [])].some(
                        (item) => item.tab.id === r.tab,
                      )
                    }
                    newAgents={reviewLaunchAgentsForReply(reviewNewAgents, r.agent)}
                    onSend={onSendReview}
                  />
                </div>
                <MarkdownView content={r.text} light={light} basePath={path} />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** 頁內浮層選單（不用 modal，不擋輸入）：把回覆寫進暫存檔並填進目標分頁輸入框。 */
function ReviewMenuButton({
  reply,
  targets,
  current,
  skippedSource,
  newAgents,
  onSend,
}: {
  reply: Reply;
  targets: ReviewTarget[];
  current?: ReviewTarget;
  /** 寫這則回覆的分頁還開著、已從選單排除：顯示一行小字說明它為何不見 */
  skippedSource: boolean;
  newAgents: AgentId[];
  onSend: (reply: Reply, dest: ReviewDestination) => Promise<void>;
}) {
  const [menuPos, setMenuPos] = useState<{ top?: number; bottom?: number; left: number } | null>(
    null,
  );
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const open = menuPos !== null;

  useEffect(() => {
    if (!open) return;
    const close = () => setMenuPos(null);
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!buttonRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        close();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    const onScroll = (e: Event) => {
      if (!menuRef.current?.contains(e.target as Node)) close();
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  const toggle = () => {
    setError(null);
    if (open) {
      setMenuPos(null);
      return;
    }
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - MENU_WIDTH - 8));
    if (window.innerHeight - rect.bottom < MENU_FLIP_HEIGHT && rect.top > MENU_FLIP_HEIGHT) {
      setMenuPos({ bottom: window.innerHeight - rect.top + 4, left });
    } else {
      setMenuPos({ top: rect.bottom + 4, left });
    }
  };

  const send = async (dest: ReviewDestination) => {
    setMenuPos(null);
    setError(null);
    setSending(true);
    try {
      await onSend(reply, dest);
    } catch (err) {
      setError(reviewErrorText(err, (e) => t("reply.reviewFailed", { err: translateError(e) })));
    } finally {
      setSending(false);
    }
  };
  const pick = (target: ReviewTarget) => send({ kind: "tab", tabId: target.tab.id });
  const item = (target: ReviewTarget) => (
    <ReviewTargetItem
      key={target.tab.id}
      target={target}
      sameAgent={isSameAgentAsReply(target.agent, reply.agent)}
      onPick={pick}
    />
  );
  const currentFirst = preferCurrentReviewTarget(current, reply.agent);
  const hasCodexLaunch =
    newAgents.includes("codex") ||
    [...targets, ...(current ? [current] : [])].some(
      (item) => item.offline && !item.disabled && item.agent === "codex",
    );

  return (
    <div className="min-w-0">
      <button
        ref={buttonRef}
        type="button"
        disabled={sending}
        aria-expanded={open}
        title={t("reply.reviewTitle")}
        onClick={toggle}
        className="flex items-center gap-1 rounded-md border border-deck-border/80 bg-deck-bg px-2 py-1 text-[11.5px] text-deck-muted hover:bg-deck-hover hover:text-deck-text disabled:opacity-50"
      >
        <SendHorizontal size={12} className="shrink-0" />
        <span>{t("reply.review")}</span>
        <ChevronDown size={11} className="shrink-0" />
      </button>
      {error && <p className="mt-1 text-[11px] text-status-alert">{error}</p>}
      {menuPos && (
        <div
          ref={menuRef}
          role="menu"
          style={{
            top: menuPos.top,
            bottom: menuPos.bottom,
            left: menuPos.left,
            width: MENU_WIDTH,
          }}
          className="fixed z-40 max-h-[60vh] overflow-y-auto rounded-lg border border-deck-border bg-deck-panel p-1 shadow-xl"
        >
          {currentFirst && current ? (
            <>
              <p className="flex items-center gap-1 px-2.5 pt-1 pb-0.5 text-[11px] text-deck-muted">
                <CornerDownLeft size={11} />
                {t("reply.reviewHere")}
              </p>
              {item(current)}
              {targets.length > 0 && (
                <>
                  <div className="my-1 border-t border-deck-border/70" />
                  <p className="px-2.5 pt-1 pb-0.5 text-[11px] text-deck-muted">
                    {t("reply.reviewOtherTabs")}
                  </p>
                  {targets.map(item)}
                </>
              )}
            </>
          ) : (
            <>
              {targets.length === 0 && (
                <p className="px-2.5 py-2 text-[11.5px] text-deck-muted">
                  {t(current ? "reply.reviewNoTabs" : "reply.reviewNoTabsNew")}
                </p>
              )}
              {targets.map(item)}
              {current && (
                <>
                  <div className="my-1 border-t border-deck-border/70" />
                  <p className="flex items-center gap-1 px-2.5 pt-1 pb-0.5 text-[11px] text-deck-muted">
                    <CornerDownLeft size={11} />
                    {t("reply.reviewHere")}
                  </p>
                  {item(current)}
                </>
              )}
            </>
          )}
          {newAgents.length > 0 && (
            <>
              <div className="my-1 border-t border-deck-border/70" />
              <p className="flex items-center gap-1 px-2.5 pt-1 pb-0.5 text-[11px] text-deck-muted">
                <Plus size={11} />
                {t("reply.reviewNewTab")}
              </p>
              {newAgents.map((agent) => (
                <button
                  key={agent}
                  type="button"
                  role="menuitem"
                  title={
                    agent === "codex"
                      ? t("reply.reviewNewCodexTitle")
                      : t("reply.reviewNewTitle", { agent: agentLabel(agent) })
                  }
                  onClick={() => void send({ kind: "new", agent })}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-deck-text hover:bg-deck-hover"
                >
                  <span className="h-2 w-2 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">
                    {t("reply.reviewNewWith", { agent: agentLabel(agent) })}
                  </span>
                  {isSameAgentAsReply(agent, reply.agent) && <SameAgentTag />}
                </button>
              ))}
            </>
          )}
          {(skippedSource || targets.length > 0 || current || newAgents.length > 0) && (
            <div className="mt-1 space-y-0.5 border-t border-deck-border/60 px-2.5 pt-1.5 pb-1 text-[11px] text-deck-muted">
              {skippedSource && <p>{t("reply.reviewSkippedSource")}</p>}
              {(targets.length > 0 || current || newAgents.length > 0) && (
                <p>{t(hasCodexLaunch ? "reply.reviewFooterCodex" : "reply.reviewFooter")}</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 「同 AI」小字：選項照樣可選，只提醒審查可能不夠獨立。 */
function SameAgentTag() {
  return (
    <span
      title={t("reply.reviewSameAgentTitle")}
      className="shrink-0 rounded border border-deck-border/80 px-1 text-[10.5px] leading-4 text-deck-muted"
    >
      {t("reply.reviewSameAgent")}
    </span>
  );
}

function ReviewTargetItem({
  target,
  sameAgent,
  onPick,
}: {
  target: ReviewTarget;
  sameAgent: boolean;
  onPick: (target: ReviewTarget) => Promise<void>;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={target.disabled}
      title={
        target.offline && !target.disabled && target.agent === "codex"
          ? t("reply.reviewWillLaunchCodexTitle", { path: target.tab.path })
          : target.offline && !target.disabled
            ? t("reply.reviewWillLaunchTitle", {
                path: target.tab.path,
                agent: agentLabel(target.agent),
              })
            : target.tab.path
      }
      onClick={() => void onPick(target)}
      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-deck-text hover:bg-deck-hover disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
    >
      {target.offline ? (
        <span className="h-2 w-2 shrink-0 rounded-full border border-deck-muted/60" />
      ) : (
        <StatusDot status={target.status} agent={target.agent} active={false} />
      )}
      <span className="min-w-0 flex-1 truncate">{target.label}</span>
      <span className="shrink-0 text-[11px] text-deck-muted">
        {target.disabled
          ? t("reply.reviewOffline")
          : target.offline
            ? t("reply.reviewWillLaunch", { agent: agentLabel(target.agent) })
            : agentLabel(target.agent)}
      </span>
      {sameAgent && !target.disabled && <SameAgentTag />}
    </button>
  );
}
