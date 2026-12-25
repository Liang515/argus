import {
  ArrowUpCircle,
  ChevronDown,
  GitBranch,
  Keyboard,
  PanelRightOpen,
  Plus,
  TriangleAlert,
  X,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AgentId, AgentIntent } from "../lib/agents";
import { type Collision, relativeCollisionPath } from "../lib/collision";
import type { CustomAgent } from "../lib/customAgents";
import type { HandoffPhase } from "../lib/handoff";
import { keys, t } from "../lib/i18n";
import { isMac } from "../lib/platform";
import { backgroundLabel, type ClaudeStatus, statusLabel } from "../lib/status";
import {
  dropIndex,
  hiddenTabIds,
  overflowAlerts,
  scrollDelta,
  type Tab,
  tabDigit,
  tabsShowingBranch,
} from "../lib/tabs";
import { AgentButtons } from "./AgentButtons";

const DOT_CLASS: Record<Exclude<ClaudeStatus, "off">, string> = {
  idle: "bg-deck-muted/60",
  running: "bg-status-running animate-pulse",
  "needs-input": "bg-status-alert",
  done: "bg-status-done",
};

export function StatusDot({
  status,
  agent,
  active,
  background,
}: {
  status: ClaudeStatus;
  agent: AgentId;
  active: boolean;
  /** 回覆結束後還在背景執行的工作：燈號角落加小黃點 */
  background?: string[];
}) {
  if (status === "off") return null;
  // 背景分頁在等確認時加光暈閃爍，讓人一眼看到
  const alert =
    status === "needs-input" && !active
      ? "animate-pulse shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-status-alert)_35%,transparent)]"
      : "";
  const running = backgroundLabel(status, background);
  const label = running ? `${statusLabel(status, agent)}\n${running}` : statusLabel(status, agent);
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`relative h-2 w-2 shrink-0 rounded-full ${DOT_CLASS[status]} ${alert}`}
    >
      {running && (
        <span className="absolute -right-[3px] -bottom-[3px] h-[6px] w-[6px] rounded-full bg-status-running ring-1 ring-deck-panel" />
      )}
    </span>
  );
}

interface Props {
  tabs: Tab[];
  activeId: string | null;
  labels: Record<string, string>;
  branches: Record<string, string | null>;
  statuses: Record<string, ClaudeStatus>;
  runningAgents: Record<string, AgentId>;
  /** 各分頁回覆結束後還在背景執行的工作 */
  background: Record<string, string[]>;
  /** 和其他分頁在短時間內改了同一個檔案（撞檔警示） */
  collisions: Record<string, Collision[]>;
  preferredAgent: AgentId;
  installed: AgentId[];
  /** 全螢幕時紅綠燈隱藏，不需要預留左側空間 */
  fullscreen: boolean;
  onSelect: (id: string) => void;
  onMove: (id: string, toIndex: number) => void;
  onClose: (id: string) => void;
  onAdd: () => void;
  onHelp: () => void;
  onAgent: (intent: AgentIntent, agent?: AgentId) => void;
  onInstallAgent: (agent: AgentId) => void;
  onAgentMenuOpen: () => void;
  customAgents: CustomAgent[];
  onCustomAgent: (agent: CustomAgent) => void;
  /** 目前分頁的交接流程 */
  handoff?: HandoffPhase;
  onHandoffClear: () => void;
  onHandoffCancel: () => void;
  /** 有新版時的版本號，沒有就是 null（不顯示任何東西） */
  updateVersion: string | null;
  updating: boolean;
  onUpdate: () => void;
  /** 側欄收著（手動或視窗太窄），就在右上角放一個展開按鈕 */
  sidebarHidden: boolean;
  /** 視窗窄，agent 按鈕收成圖示 */
  compact: boolean;
  /** 視窗更窄：「新對話」「更新」也只留圖示，並藏起快捷鍵按鈕（⌘/ 仍可用） */
  tight: boolean;
  onShowSidebar: () => void;
}

export function TabBar({
  tabs,
  activeId,
  labels,
  branches,
  statuses,
  runningAgents,
  background,
  collisions,
  preferredAgent,
  installed,
  fullscreen,
  onSelect,
  onMove,
  onClose,
  onAdd,
  onHelp,
  onAgent,
  onInstallAgent,
  onAgentMenuOpen,
  customAgents,
  onCustomAgent,
  handoff,
  onHandoffClear,
  onHandoffCancel,
  updateVersion,
  updating,
  onUpdate,
  sidebarHidden,
  compact,
  tight,
  onShowSidebar,
}: Props) {
  const activeStatus = activeId ? (statuses[activeId] ?? "off") : "off";
  const activeIndex = activeId ? tabs.findIndex((t) => t.id === activeId) : -1;
  const withBranch = tabsShowingBranch(tabs, activeId);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState<string[]>([]);
  const hiddenRef = useRef<string[]>([]);
  const realignsLeft = useRef(0);

  // 拖曳排序：用 pointer 事件自己處理（Tauri 在 macOS 會攔截 HTML5 拖放）
  const tabEls = useRef(new Map<string, HTMLDivElement>());
  const drag = useRef<{ id: string; startX: number; moved: boolean } | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  const onPointerDown = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0) return;
    drag.current = { id, startX: e.clientX, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (!d.moved) {
      if (Math.abs(e.clientX - d.startX) < 4) return;
      d.moved = true;
      setDraggingId(d.id);
    }
    const midpoints = tabs.map((t) => {
      const rect = tabEls.current.get(t.id)?.getBoundingClientRect();
      return rect ? rect.left + rect.width / 2 : Number.NaN;
    });
    onMove(
      d.id,
      dropIndex(
        midpoints,
        tabs.findIndex((t) => t.id === d.id),
        e.clientX,
      ),
    );
  };
  // 分頁放不下時，記下哪些不在畫面上，給「全部分頁」按鈕用；回傳清單是否有變動
  const measure = useCallback((): boolean => {
    const scroller = scrollerRef.current;
    if (!scroller) return false;
    const view = scroller.getBoundingClientRect();
    // 版面還沒排好（寬度 0）時量不準，等下一次尺寸變化再量
    if (view.width === 0) return false;
    const rects = [...tabEls.current].map(([id, el]) => {
      const r = el.getBoundingClientRect();
      return { id, left: r.left, right: r.right };
    });
    const next = hiddenTabIds(view, rects);
    if (hiddenRef.current.join() === next.join()) return false;
    hiddenRef.current = next;
    setHidden(next);
    return true;
  }, []);

  /** 把目前分頁完整捲進分頁列可見範圍（含最右邊的 ×）。 */
  const revealActive = useCallback((id: string | null) => {
    const scroller = scrollerRef.current;
    const el = id ? tabEls.current.get(id) : undefined;
    if (!scroller || !el) return;
    const delta = scrollDelta(scroller.getBoundingClientRect(), el.getBoundingClientRect());
    if (delta !== 0) scroller.scrollLeft += delta;
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 分頁或名稱變動時重新量
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    scroller.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [measure, tabs, labels, branches]);

  // 切到或移到看不到的分頁（⌘⇧[ ]、⌘⇧← →、⌘數字、⌘K、選單）時捲過去；
  // 若捲動讓「全部分頁」按鈕改變寬度、擠窄分頁區，下一輪 render 再對齊一次，避免把 × 切掉。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 分頁位置改變（⌘⇧← →）也要跟著捲
  useLayoutEffect(() => {
    if (!activeId || draggingId) return;
    revealActive(activeId);
    realignsLeft.current = measure() ? 2 : 0;
  }, [activeId, activeIndex, draggingId, revealActive, measure]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: hidden 變動會改變 TabsMenu 寬度
  useLayoutEffect(() => {
    if (!activeId || realignsLeft.current <= 0) return;
    realignsLeft.current -= 1;
    revealActive(activeId);
    if (!measure()) realignsLeft.current = 0;
  }, [hidden, activeId, revealActive, measure]);

  const onPointerUp = (e: React.PointerEvent, id: string) => {
    const d = drag.current;
    drag.current = null;
    setDraggingId(null);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    // 沒有拖動才算點擊
    if (d && !d.moved) onSelect(id);
  };
  return (
    <header
      data-tauri-drag-region
      className={`flex h-10 shrink-0 items-center gap-1 border-b border-deck-border bg-deck-panel pr-2 ${fullscreen || !isMac ? "pl-2" : "pl-[84px]"}`}
    >
      {/* 分頁不壓縮（名稱要看得清楚），放不下就捲動，或用右邊的「全部分頁」選單 */}
      <div
        ref={scrollerRef}
        data-tauri-drag-region
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
      >
        {tabs.map((tab, i) => {
          const active = tab.id === activeId;
          const branch = withBranch.has(tab.id) ? branches[tab.id] : null;
          const digit = tabDigit(i, tabs.length);
          return (
            <div
              key={tab.id}
              ref={(el) => {
                if (el) tabEls.current.set(tab.id, el);
                else tabEls.current.delete(tab.id);
              }}
              className={`group flex h-7 ${draggingId === tab.id ? "opacity-70 ring-1 ring-deck-border" : ""} shrink-0 items-center rounded-md text-[12.5px] transition-colors ${
                active
                  ? "bg-deck-hover text-deck-text shadow-[inset_0_0_0_1px_var(--color-deck-border)]"
                  : "text-deck-muted hover:bg-deck-hover/60 hover:text-deck-text"
              }`}
              title={`${tab.path}${branches[tab.id] ? `  ⑂ ${branches[tab.id]}` : ""}${digit ? `  (${keys(`⌘${digit}`)})` : ""}\n${t("tab.dragHint")}`}
            >
              <button
                type="button"
                onPointerDown={(e) => onPointerDown(e, tab.id)}
                onPointerMove={onPointerMove}
                onPointerUp={(e) => onPointerUp(e, tab.id)}
                onPointerCancel={(e) => onPointerUp(e, tab.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") onSelect(tab.id);
                }}
                className="flex h-full min-w-0 items-center gap-1.5 pl-2.5 pr-1"
              >
                <StatusDot
                  status={statuses[tab.id] ?? "off"}
                  agent={runningAgents[tab.id] ?? "claude"}
                  active={active}
                  background={background[tab.id]}
                />
                {collisions[tab.id] && (
                  <CollisionMark tab={tab} collisions={collisions[tab.id]} labels={labels} />
                )}
                <span className="max-w-36 truncate font-medium">{labels[tab.id]}</span>
                {branch && (
                  <span className="flex items-center gap-0.5 text-[11px] text-deck-muted">
                    <GitBranch size={11} className="shrink-0" />
                    <span className="max-w-24 truncate">{branch}</span>
                  </span>
                )}
              </button>
              <button
                type="button"
                aria-label={t("tab.close")}
                onClick={() => onClose(tab.id)}
                className={`mr-1 rounded p-0.5 hover:bg-deck-border ${active ? "opacity-70" : "opacity-0 group-hover:opacity-70"}`}
              >
                <X size={12} />
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        aria-label={t("tab.add")}
        title={t("tab.addTitle")}
        onClick={onAdd}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-deck-muted hover:bg-deck-hover hover:text-deck-text"
      >
        <Plus size={15} />
      </button>
      {hidden.length > 0 && (
        <TabsMenu
          tabs={tabs}
          activeId={activeId}
          labels={labels}
          branches={branches}
          statuses={statuses}
          runningAgents={runningAgents}
          background={background}
          hidden={hidden}
          onSelect={onSelect}
        />
      )}
      {updateVersion && (
        <button
          type="button"
          onClick={onUpdate}
          disabled={updating}
          aria-label={
            updating ? t("update.installing") : t("update.button", { version: updateVersion })
          }
          title={t("update.buttonTitle", { version: updateVersion })}
          className="flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-[12px] text-deck-accent hover:bg-deck-hover disabled:opacity-60"
        >
          <ArrowUpCircle size={13} />
          {!tight &&
            (updating ? t("update.installing") : t("update.button", { version: updateVersion }))}
        </button>
      )}
      {activeId && (
        <AgentButtons
          status={activeStatus}
          running={runningAgents[activeId] ?? "claude"}
          preferred={preferredAgent}
          installed={installed}
          onAction={onAgent}
          onInstall={onInstallAgent}
          onMenuOpen={onAgentMenuOpen}
          custom={customAgents}
          onCustom={onCustomAgent}
          handoff={handoff}
          onHandoffClear={onHandoffClear}
          onHandoffCancel={onHandoffCancel}
          compact={compact}
          tight={tight}
        />
      )}
      {!tight && (
        <button
          type="button"
          aria-label={t("tab.shortcuts")}
          title={t("tab.shortcutsTitle")}
          onClick={onHelp}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-deck-muted hover:bg-deck-hover hover:text-deck-text"
        >
          <Keyboard size={15} />
        </button>
      )}
      {sidebarHidden && activeId && (
        <button
          type="button"
          aria-label={t("app.showSidebar")}
          title={`${t("app.showSidebar")} (${keys("⌘B")})`}
          onClick={onShowSidebar}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-deck-muted hover:bg-deck-hover hover:text-deck-text"
        >
          <PanelRightOpen size={15} />
        </button>
      )}
    </header>
  );
}

/** 撞檔警示：滑過顯示和哪個分頁、哪些檔案撞到。 */
function CollisionMark({
  tab,
  collisions,
  labels,
}: {
  tab: Tab;
  collisions: Collision[];
  labels: Record<string, string>;
}) {
  const others = [...new Set(collisions.flatMap((c) => c.others))]
    .map((id) => labels[id] ?? id)
    .join(t("tab.listSep"));
  const files = collisions.map((c) => relativeCollisionPath(c.path, tab.path)).join("\n");
  const label = t("tab.collision", { others, files });
  return (
    <span role="img" aria-label={label} title={label} className="flex shrink-0 text-status-running">
      <TriangleAlert size={12} />
    </span>
  );
}

/** 分頁列放不下時出現：列出所有分頁，看不到的分頁有狀況時按鈕上會有提醒點。 */
function TabsMenu({
  tabs,
  activeId,
  labels,
  branches,
  statuses,
  runningAgents,
  background,
  hidden,
  onSelect,
}: {
  tabs: Tab[];
  activeId: string | null;
  labels: Record<string, string>;
  branches: Record<string, string | null>;
  statuses: Record<string, ClaudeStatus>;
  runningAgents: Record<string, AgentId>;
  /** 各分頁回覆結束後還在背景執行的工作 */
  background: Record<string, string[]>;
  hidden: string[];
  onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (
        e instanceof KeyboardEvent
          ? e.key === "Escape"
          : !menuRef.current?.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
    };
  }, [open]);

  const alerts = overflowAlerts(hidden.map((id) => statuses[id] ?? "off"));
  // 提醒點的說明要寫對是哪個 agent（例如 agy 執行中）
  const agentFor = (status: ClaudeStatus) =>
    runningAgents[hidden.find((id) => (statuses[id] ?? "off") === status) ?? ""] ?? "claude";
  const title = t("tab.hiddenCount", { count: hidden.length });

  return (
    <div ref={menuRef} className="relative shrink-0">
      <button
        type="button"
        aria-label={t("tab.allTabs")}
        aria-expanded={open}
        title={title}
        onClick={() => setOpen((o) => !o)}
        className="flex h-7 items-center gap-1 rounded-md px-1.5 text-[12px] text-deck-muted hover:bg-deck-hover hover:text-deck-text"
      >
        {alerts.map((status) => (
          <StatusDot key={status} status={status} agent={agentFor(status)} active={false} />
        ))}
        <span>{hidden.length}</span>
        <ChevronDown size={13} />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute top-8 right-0 z-40 max-h-[70vh] w-72 overflow-y-auto rounded-lg border border-deck-border bg-deck-panel p-1 shadow-xl"
        >
          <p className="px-2.5 pt-1 pb-1.5 text-[11px] text-deck-muted">{t("tab.allTabs")}</p>
          {tabs.map((tab, i) => {
            const status = statuses[tab.id] ?? "off";
            const branch = branches[tab.id];
            const digit = tabDigit(i, tabs.length);
            return (
              <button
                key={tab.id}
                type="button"
                role="menuitem"
                title={tab.path}
                onClick={() => {
                  setOpen(false);
                  onSelect(tab.id);
                }}
                className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12.5px] hover:bg-deck-hover ${
                  tab.id === activeId ? "bg-deck-hover text-deck-text" : "text-deck-text"
                } ${hidden.includes(tab.id) ? "" : "opacity-60"}`}
              >
                <span className="flex w-2 shrink-0 justify-center">
                  <StatusDot
                    status={status}
                    agent={runningAgents[tab.id] ?? "claude"}
                    active={tab.id === activeId}
                    background={background[tab.id]}
                  />
                </span>
                <span className="min-w-0 flex-1 truncate">{labels[tab.id]}</span>
                {branch && (
                  <span className="max-w-24 truncate text-[11px] text-deck-muted">{branch}</span>
                )}
                {digit && <kbd className="text-[11px] text-deck-muted">{keys(`⌘${digit}`)}</kbd>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
