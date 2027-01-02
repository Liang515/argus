import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, Plus, SendHorizontal } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { AGENTS, type AgentId } from "../lib/agents";
import { t, translateError } from "../lib/i18n";
import { relativeTime } from "../lib/recap";
import { nextOpenReply, type Reply, replyExcerpt } from "../lib/replies";
import {
  isSameAgentAsReply,
  type ReviewDestination,
  type ReviewMark,
  type ReviewMarks,
  type ReviewTarget,
  reviewErrorText,
  reviewLaunchAgentsForReply,
  reviewMarkText,
  reviewMenuTabs,
} from "../lib/review";
import { MarkdownView } from "./MarkdownView";
import { StatusDot } from "./TabBar";

const TIME_TICK_MS = 60 * 1000;
/** 收合時只放指令開頭，避免把貼上的長文塞進 DOM。 */
const PROMPT_PREVIEW_CHARS = 200;
const MENU_WIDTH = 240;
const MENU_FLIP_HEIGHT = 220;

function agentLabel(agent: string): string {
  return AGENTS[agent as AgentId]?.label ?? agent;
}

/** 「你：…」：使用者這一輪說的話，收合時只留開頭。 */
function PromptLine({ text, className }: { text: string; className: string }) {
  return (
    <span className={`mt-0.5 text-deck-muted ${className}`}>
      <span className="mr-1.5 text-[11px] text-deck-accent">{t("act.you")}</span>
      {text}
    </span>
  );
}

/** 側欄「對話」：這個專案每一輪使用者說的話和 agent 的回覆，新的在上；最新一則預設展開。 */
export function ReplyPanel({
  path,
  signal,
  working,
  light,
  reviewTargets,
  reviewCurrent,
  reviewNewAgents,
  onSendReview,
  reviewMarks,
  tabLabels,
}: {
  path: string;
  /** 有新回覆時會變，重新讀檔 */
  signal: number;
  /** 目前分頁這一輪使用者說的話（還在進行，沒有回覆） */
  working?: string;
  light: boolean;
  /** 可送去審查的同專案分頁（已排序，有 agent 在跑的在前） */
  reviewTargets: ReviewTarget[];
  /** 目前分頁本身：回覆是整個專案共用的，可能是別的分頁寫的，切回來就能直接請這個分頁審查 */
  reviewCurrent?: ReviewTarget;
  /** 能開新分頁來審查的 agent（有安裝且可啟動審查） */
  reviewNewAgents: AgentId[];
  onSendReview: (reply: Reply, dest: ReviewDestination) => Promise<void>;
  /** 各則回覆送去審查的紀錄 */
  reviewMarks: ReviewMarks;
  /** 分頁 id → 目前的分頁名稱 */
  tabLabels: Record<string, string>;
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
  if (replies.length === 0 && !working) {
    return <p className="px-3 py-2 text-deck-muted">{t("reply.empty")}</p>;
  }
  return (
    <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 py-1.5">
      {working && (
        <li className="min-w-0 rounded-md border border-deck-border/60 border-dashed px-2.5 py-1.5">
          <span className="flex items-center gap-1.5 text-[11px] text-deck-muted">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-status-running" />
            {t("reply.working")}
          </span>
          <PromptLine text={working} className="line-clamp-2" />
        </li>
      )}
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
              {!expanded && r.prompt && (
                <PromptLine
                  text={r.prompt.slice(0, PROMPT_PREVIEW_CHARS)}
                  className="block truncate"
                />
              )}
              {!expanded && (
                <span className="mt-0.5 line-clamp-2 text-deck-text">{excerpts[r.id]}</span>
              )}
              <ReviewSentNote marks={reviewMarks[r.id]} labels={tabLabels} now={now} />
            </button>
            {expanded && (
              <div className="min-w-0 border-t border-deck-border/60 px-2.5 py-2 select-text">
                {r.prompt && (
                  <div className="mb-2 max-h-40 overflow-y-auto rounded bg-deck-bg px-2 py-1.5 break-words whitespace-pre-wrap">
                    <span className="mr-1.5 text-[11px] text-deck-accent">{t("act.you")}</span>
                    {r.prompt}
                  </div>
                )}
                <div className="mb-2 flex items-center justify-between gap-2 select-none">
                  <ReviewMenuButton
                    reply={r}
                    tabs={reviewMenuTabs(reviewTargets, reviewCurrent, r.tab, r.agent)}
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

/**
 * 頁內浮層選單（不用 modal，不擋輸入）：把回覆寫進暫存檔並填進目標分頁輸入框。
 * 版面固定：「這個分頁」→ 其他分頁 →「開新分頁」；說明只放在 tooltip，不在選單裡加小字。
 */
function ReviewMenuButton({
  reply,
  tabs,
  newAgents,
  onSend,
}: {
  reply: Reply;
  /** 已排除原分頁：目前分頁固定第一，其他分頁接在後面 */
  tabs: { current?: ReviewTarget; others: ReviewTarget[] };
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
  const item = (target: ReviewTarget, label = target.label) => (
    <ReviewTargetItem
      key={target.tab.id}
      target={target}
      label={label}
      sameAgent={isSameAgentAsReply(target.agent, reply.agent)}
      onPick={pick}
    />
  );
  const hasTabs = !!tabs.current || tabs.others.length > 0;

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
          {tabs.current && item(tabs.current, t("reply.reviewHere"))}
          {tabs.others.map((target) => item(target))}
          {!hasTabs && newAgents.length === 0 && (
            <p className="px-2.5 py-2 text-[11.5px] text-deck-muted">{t("reply.reviewNone")}</p>
          )}
          {newAgents.length > 0 && (
            <>
              {hasTabs && <div className="my-1 border-t border-deck-border/70" />}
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
        </div>
      )}
    </div>
  );
}

/** 「已送審 → 分頁」小字：收合時也看得到；送過幾次時顯示最近一次，全部列在 tooltip。 */
function ReviewSentNote({
  marks,
  labels,
  now,
}: {
  marks?: ReviewMark[];
  labels: Record<string, string>;
  now: number;
}) {
  if (!marks?.length) return null;
  const lines = marks.map((mark) => reviewMarkText(mark, labels, now));
  return (
    <span title={lines.join("\n")} className="mt-0.5 block truncate text-[11px] text-deck-muted">
      {lines[0]}
    </span>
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
  label,
  sameAgent,
  onPick,
}: {
  target: ReviewTarget;
  label: string;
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
            : target.disabled
              ? target.tab.path
              : t("reply.reviewFillTitle", { path: target.tab.path })
      }
      onClick={() => void onPick(target)}
      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] text-deck-text hover:bg-deck-hover disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
    >
      {target.offline ? (
        <span className="h-2 w-2 shrink-0 rounded-full border border-deck-muted/60" />
      ) : (
        <StatusDot status={target.status} agent={target.agent} active={false} />
      )}
      <span className="min-w-0 flex-1 truncate">{label}</span>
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
