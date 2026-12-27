import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow, UserAttentionType } from "@tauri-apps/api/window";
import { useEffect, useRef } from "react";
import { AGENTS, type AgentId, isAgentId } from "../lib/agents";
import { pendingAttentionCount, shouldNotifyTransition, windowTitle } from "../lib/attention";
import { t } from "../lib/i18n";
import { isMac } from "../lib/platform";
import type { ClaudeStatus } from "../lib/status";
import type { Tab } from "../lib/tabs";

interface Input {
  tabs: Tab[];
  statuses: Record<string, ClaudeStatus>;
  activeId: string | null;
  windowFocused: boolean;
  runningAgents: Record<string, AgentId>;
  labels: Record<string, string>;
}

/** 有 agent 等使用者確認時的提醒：視窗標題、Dock 紅點、系統通知。判斷規則在 lib/attention.ts。 */
export function useAttention({
  tabs,
  statuses,
  activeId,
  windowFocused,
  runningAgents,
  labels,
}: Input) {
  const prevStatuses = useRef<Record<string, ClaudeStatus>>({});
  const notifiedAt = useRef<Record<string, number>>({});
  const lastBadge = useRef<number>(-1);
  const lastTitle = useRef<string>("");

  // 背景視窗或背景分頁有 agent 等確認時更新 Dock 紅點與視窗標題；切回前景清掉系統提醒
  useEffect(() => {
    const pending = pendingAttentionCount(tabs, statuses, activeId, windowFocused);
    const win = getCurrentWindow();
    const title = windowTitle(pending);
    if (title !== lastTitle.current) {
      lastTitle.current = title;
      void win.setTitle(title).catch(() => {});
    }
    if (isMac && pending !== lastBadge.current) {
      lastBadge.current = pending;
      void win.setBadgeCount(pending > 0 ? pending : undefined).catch(() => {});
    }
    if (windowFocused || pending === 0) {
      void win.requestUserAttention(null).catch(() => {});
    }
  }, [tabs, statuses, activeId, windowFocused]);

  // 視窗不在前景時，有分頁剛進入「等待確認」就跳一次溫和提醒（Dock 彈跳／工作列閃爍＋系統通知）
  useEffect(() => {
    const now = Date.now();
    const openIds = new Set(tabs.map((tab) => tab.id));
    for (const id of Object.keys(notifiedAt.current)) {
      if (!openIds.has(id)) delete notifiedAt.current[id];
    }
    let requestedAttention = false;
    for (const tab of tabs) {
      const prev = prevStatuses.current[tab.id] ?? "off";
      const next = statuses[tab.id] ?? "off";
      if (!shouldNotifyTransition(prev, next, windowFocused, notifiedAt.current[tab.id], now)) {
        continue;
      }
      notifiedAt.current[tab.id] = now;
      if (!requestedAttention) {
        requestedAttention = true;
        void getCurrentWindow()
          .requestUserAttention(UserAttentionType.Informational)
          .catch(() => {});
      }
      const agent = runningAgents[tab.id] ?? (isAgentId(tab.agent) ? tab.agent : "claude");
      const body = t("notify.needsInput", {
        tab: labels[tab.id] ?? tab.path,
        agent: AGENTS[agent].label,
      });
      void invoke("send_system_notification", { title: "Argus", body, tabId: tab.id }).catch(
        () => {},
      );
    }
    prevStatuses.current = { ...statuses };
  }, [tabs, statuses, runningAgents, labels, windowFocused]);
}
