/**
 * ⌘K 切換器與 ⌘⇧A、⌘⇧T 選單裡的動作：依目前狀態決定列哪些、順序與文字。
 * 只負責組清單，實際執行由 App 傳進來的函式處理。
 */
import type { PaletteAction } from "../components/CommandPalette";
import { AGENT_IDS, AGENTS, type AgentId, type AgentIntent, buttonMode } from "./agents";
import type { CustomAgent } from "./customAgents";
import type { HandoffPhase } from "./handoff";
import { keys, type Lang, t } from "./i18n";
import { isMac } from "./platform";
import type { EditorInfo } from "./project";
import type { ClaudeStatus } from "./status";
import type { Tab } from "./tabs";
import { THEME_IDS, type ThemeId } from "./themes";

const THEME_NAME_KEY = {
  argus: "theme.argus",
  "clear-dark": "theme.clearDark",
  "terminal-app": "theme.terminalApp",
} as const;

/** ⌘⇧T：在目前專案再開一個分頁的方式。 */
export function duplicatePaletteActions(
  duplicate: (mode: "same" | "worktree") => void,
): PaletteAction[] {
  return [
    {
      id: "dup-same",
      label: t("app.dupSame"),
      run: () => duplicate("same"),
    },
    {
      id: "dup-worktree",
      label: t("app.dupWorktree"),
      run: () => duplicate("worktree"),
    },
  ];
}

export interface AgentPaletteState {
  installed: AgentId[];
  activePreferred: AgentId;
  customAgents: CustomAgent[];
}

export interface AgentPaletteHandlers {
  agentAction: (intent: AgentIntent, agent?: AgentId) => void;
  customAction: (agent: CustomAgent) => void;
  installAgent: (agent: AgentId) => void;
}

/** ⌘⇧A：和右上角 agent 選單同一批，預設的排最前面（直接按 Enter 就是它），沒裝的排最後。 */
export function agentPaletteActions(
  { installed, activePreferred, customAgents }: AgentPaletteState,
  run: AgentPaletteHandlers,
): PaletteAction[] {
  const ready = AGENT_IDS.filter((id) => installed.includes(id));
  ready.sort((a, b) => Number(b === activePreferred) - Number(a === activePreferred));
  return [
    ...ready.map((id) => ({
      id: `pick-${id}`,
      label: AGENTS[id].label,
      hint: AGENTS[id].start,
      run: () => run.agentAction("new", id),
    })),
    ...customAgents.map((agent) => ({
      id: `pick-custom-${agent.name}`,
      label: agent.name,
      hint: t("custom.heading"),
      run: () => run.customAction(agent),
    })),
    // 只在新分頁打好安裝指令，不會自動執行
    ...AGENT_IDS.filter((id) => !installed.includes(id)).map((id) => ({
      id: `pick-install-${id}`,
      label: t("agent.installHeading", { agent: AGENTS[id].label }),
      hint: t("agent.notInstalled"),
      run: () => run.installAgent(id),
    })),
  ];
}

export interface MainPaletteState {
  activeTab: Tab | undefined;
  activeStatus: ClaudeStatus;
  activeRunning: AgentId;
  activeHandoff: HandoffPhase | undefined;
  installed: AgentId[];
  customAgents: CustomAgent[];
  /** null 表示還沒偵測完 */
  editors: EditorInfo[] | null;
  sidebarOpen: boolean;
  uiLang: Lang;
  themeId: ThemeId;
  duplicateActions: PaletteAction[];
}

export interface MainPaletteHandlers {
  flipSidebar: () => void;
  showOverlay: (kind: "recap" | "help") => void;
  editCustomAgents: () => void;
  switchLang: (lang: Lang) => void;
  zoom: (delta: -1 | 0 | 1) => void;
  pickTheme: (id: ThemeId) => void;
  chooseEditor: (id: string) => void;
  openIn: (path: string, target: string, label: string) => void;
  agentAction: (intent: AgentIntent, agent?: AgentId) => void;
  customAction: (agent: CustomAgent) => void;
  startHandoff: () => void;
  clearAfterHandoff: () => void;
  cancelHandoff: () => void;
  closeTab: (id: string) => void;
}

/** ⌘K：介面設定永遠都有；有分頁時再加上打開專案、agent、自訂指令與分頁操作。 */
export function mainPaletteActions(
  {
    activeTab,
    activeStatus,
    activeRunning,
    activeHandoff,
    installed,
    customAgents,
    editors,
    sidebarOpen,
    uiLang,
    themeId,
    duplicateActions,
  }: MainPaletteState,
  run: MainPaletteHandlers,
  mac: boolean = isMac,
): PaletteAction[] {
  const list: PaletteAction[] = [
    {
      id: "sidebar",
      label: sidebarOpen ? t("app.hideSidebar") : t("app.showSidebar"),
      hint: keys("⌘B"),
      run: run.flipSidebar,
    },
    { id: "recap", label: t("recap.title"), hint: keys("⌘J"), run: () => run.showOverlay("recap") },
    {
      id: "help",
      label: t("app.shortcutHelp"),
      hint: keys("⌘/"),
      run: () => run.showOverlay("help"),
    },
    { id: "custom-edit", label: t("custom.edit"), run: run.editCustomAgents },
    // 兩種語言都寫，用哪種語言搜尋都找得到
    ...(
      [
        ["zh-TW", "繁體中文"],
        ["en", "English"],
      ] as const
    ).map(([id, name]) => ({
      id: `lang-${id}`,
      label: `語言 / Language：${name}`,
      hint: id === uiLang ? "✓" : undefined,
      run: () => run.switchLang(id),
    })),
    {
      id: "zoom-in",
      label: t("app.zoomIn"),
      hint: keys("⌘+"),
      run: () => run.zoom(1),
    },
    {
      id: "zoom-out",
      label: t("app.zoomOut"),
      hint: keys("⌘−"),
      run: () => run.zoom(-1),
    },
    {
      id: "zoom-reset",
      label: t("app.zoomReset"),
      hint: keys("⌘0"),
      run: () => run.zoom(0),
    },
    ...THEME_IDS.filter((id) => mac || id !== "terminal-app").map((id) => ({
      id: `theme-${id}`,
      label: t("theme.pick", { name: t(THEME_NAME_KEY[id]) }),
      hint: id === themeId ? "✓" : undefined,
      run: () => run.pickTheme(id),
    })),
  ];
  if (activeTab) {
    for (const { id, label } of [...(editors ?? []), { id: "finder", label: keys("Finder") }]) {
      list.push({
        id: `open-${id}`,
        label: t("app.openIn", { app: label }),
        run: () => {
          if (id !== "finder") run.chooseEditor(id);
          run.openIn(activeTab.path, id, label);
        },
      });
    }
    const mode = buttonMode(activeStatus, activeRunning);
    if (mode === "launch") {
      for (const agent of installed) {
        const { label, start, resume } = AGENTS[agent];
        list.push(
          {
            id: `start-${agent}`,
            label: t("app.run", { agent: label, cmd: start }),
            run: () => run.agentAction("new", agent),
          },
          {
            id: `resume-${agent}`,
            label: t("app.resumePast", { agent: label, cmd: resume }),
            run: () => run.agentAction("resume", agent),
          },
        );
      }
    } else {
      const inSession = AGENTS[activeRunning].inSession;
      const agentLabel = AGENTS[activeRunning].label;
      if (activeHandoff && inSession) {
        if (activeHandoff === "confirm" && mode === "session") {
          list.push({
            id: "handoff-clear",
            label: t("app.handoffClear", { agent: agentLabel, cmd: inSession.newChat }),
            run: () => run.clearAfterHandoff(),
          });
        }
        list.push({ id: "handoff-cancel", label: t("app.handoffCancel"), run: run.cancelHandoff });
      } else if (mode === "session" && inSession) {
        list.push(
          {
            id: "agent-new",
            label: t("app.agentNew", { agent: agentLabel, cmd: inSession.newChat }),
            run: () => run.agentAction("new"),
          },
          {
            id: "agent-resume",
            label: t("app.agentSwitch", { agent: agentLabel, cmd: inSession.switchChat }),
            run: () => run.agentAction("resume"),
          },
          {
            id: "agent-handoff",
            label: t("app.agentHandoff", { agent: agentLabel }),
            run: () => run.startHandoff(),
          },
        );
      }
      for (const agent of installed) {
        const { label, start } = AGENTS[agent];
        list.push({
          id: `new-tab-${agent}`,
          label: t("app.runInNewTab", { agent: label, cmd: start }),
          run: () => run.agentAction("new", agent),
        });
      }
    }
    for (const agent of customAgents) {
      list.push({
        id: `custom-${agent.name}`,
        label: t("custom.run", { name: agent.name, cmd: agent.command }),
        run: () => run.customAction(agent),
      });
    }
    list.push(
      ...duplicateActions.map((a) => ({ ...a, label: t("app.anotherTab", { label: a.label }) })),
      {
        id: "close-tab",
        label: t("app.closeCurrent"),
        hint: keys("⌘W"),
        run: () => run.closeTab(activeTab.id),
      },
    );
  }
  return list;
}
