import { describe, expect, it, vi } from "vitest";
import type { CustomAgent } from "./customAgents";
import {
  agentPaletteActions,
  duplicatePaletteActions,
  type MainPaletteHandlers,
  type MainPaletteState,
  mainPaletteActions,
} from "./paletteActions";

const custom: CustomAgent = { name: "審查", command: "claude --model opus", base: "claude" };

const handlers = () =>
  ({
    flipSidebar: vi.fn(),
    showOverlay: vi.fn(),
    editCustomAgents: vi.fn(),
    switchLang: vi.fn(),
    zoom: vi.fn(),
    pickTheme: vi.fn(),
    chooseEditor: vi.fn(),
    openIn: vi.fn(),
    agentAction: vi.fn(),
    customAction: vi.fn(),
    startHandoff: vi.fn(),
    clearAfterHandoff: vi.fn(),
    cancelHandoff: vi.fn(),
    closeTab: vi.fn(),
  }) satisfies MainPaletteHandlers;

const base: MainPaletteState = {
  activeTab: { id: "a", path: "/p/a" },
  activeStatus: "off",
  activeRunning: "claude",
  activeHandoff: undefined,
  installed: ["claude", "codex"],
  customAgents: [],
  editors: [{ id: "vscode", label: "VS Code" }],
  sidebarOpen: true,
  uiLang: "zh-TW",
  themeId: "argus",
  duplicateActions: duplicatePaletteActions(() => {}),
};

const build = (state: Partial<MainPaletteState> = {}, run = handlers(), mac = true) =>
  mainPaletteActions({ ...base, ...state }, run, mac);
const ids = (state?: Partial<MainPaletteState>, mac = true) =>
  build(state, handlers(), mac).map((a) => a.id);

const SETTINGS = [
  "sidebar",
  "recap",
  "help",
  "custom-edit",
  "lang-zh-TW",
  "lang-en",
  "zoom-in",
  "zoom-out",
  "zoom-reset",
  "theme-argus",
  "theme-clear-dark",
  "theme-terminal-app",
];
const OPEN = ["open-vscode", "open-finder"];
const TAB = ["dup-same", "dup-worktree", "close-tab"];
const NEW_TAB = ["new-tab-claude", "new-tab-codex"];

describe("mainPaletteActions", () => {
  it("沒有分頁時只有介面設定", () => {
    expect(ids({ activeTab: undefined })).toEqual(SETTINGS);
  });

  it("「跟隨終端機」配色只有 macOS 有", () => {
    expect(ids({ activeTab: undefined }, false)).toEqual(
      SETTINGS.filter((id) => id !== "theme-terminal-app"),
    );
  });

  it("沒有 agent 在跑：每個裝了的 agent 都能啟動或接續", () => {
    expect(ids()).toEqual([
      ...SETTINGS,
      ...OPEN,
      "start-claude",
      "resume-claude",
      "start-codex",
      "resume-codex",
      ...TAB,
    ]);
  });

  it("agent 閒置：新對話、切換對話、交接，其他 agent 開新分頁", () => {
    expect(ids({ activeStatus: "idle" })).toEqual([
      ...SETTINGS,
      ...OPEN,
      "agent-new",
      "agent-resume",
      "agent-handoff",
      ...NEW_TAB,
      ...TAB,
    ]);
  });

  it("agent 工作中：不列會打斷它的動作", () => {
    expect(ids({ activeStatus: "running" })).toEqual([...SETTINGS, ...OPEN, ...NEW_TAB, ...TAB]);
  });

  it("交接寫完才能清除，還在寫時只能取消", () => {
    const handoff = (state: Partial<MainPaletteState>) =>
      ids(state).filter((id) => id.startsWith("handoff-") || id.startsWith("agent-"));
    expect(handoff({ activeStatus: "running", activeHandoff: "writing" })).toEqual([
      "handoff-cancel",
    ]);
    expect(handoff({ activeStatus: "done", activeHandoff: "confirm" })).toEqual([
      "handoff-clear",
      "handoff-cancel",
    ]);
  });

  it("自訂指令排在 agent 後面、分頁操作前面", () => {
    expect(ids({ activeStatus: "running", customAgents: [custom] }).slice(-4)).toEqual([
      "custom-審查",
      ...TAB,
    ]);
  });

  it("編輯器還沒偵測完時仍可用 Finder 打開", () => {
    expect(ids({ editors: null })).toContain("open-finder");
  });

  it("目前的語言與配色打勾", () => {
    const checked = build({ uiLang: "en", themeId: "clear-dark" })
      .filter((a) => a.hint === "✓")
      .map((a) => a.id);
    expect(checked).toEqual(["lang-en", "theme-clear-dark"]);
  });

  it("執行時呼叫對應的動作", () => {
    const run = handlers();
    const pick = (id: string, state?: Partial<MainPaletteState>) =>
      build(state, run)
        .find((a) => a.id === id)
        ?.run();

    pick("open-vscode");
    expect(run.chooseEditor).toHaveBeenCalledWith("vscode");
    expect(run.openIn).toHaveBeenCalledWith("/p/a", "vscode", "VS Code");
    // Finder 不是編輯器，不能記成偏好
    pick("open-finder");
    expect(run.chooseEditor).toHaveBeenCalledTimes(1);

    pick("resume-codex");
    expect(run.agentAction).toHaveBeenLastCalledWith("resume", "codex");
    // 在目前對話裡操作時不指定 agent，指定了會變成開新分頁
    pick("agent-new", { activeStatus: "idle" });
    expect(run.agentAction).toHaveBeenLastCalledWith("new");

    pick("zoom-out");
    expect(run.zoom).toHaveBeenLastCalledWith(-1);
    pick("zoom-reset");
    expect(run.zoom).toHaveBeenLastCalledWith(0);
    pick("recap");
    expect(run.showOverlay).toHaveBeenLastCalledWith("recap");
    pick("close-tab");
    expect(run.closeTab).toHaveBeenCalledWith("a");
  });
});

describe("agentPaletteActions", () => {
  const run = () => ({ agentAction: vi.fn(), customAction: vi.fn(), installAgent: vi.fn() });

  it("預設的最前面，接著其他裝了的、自訂指令，沒裝的最後", () => {
    const actions = agentPaletteActions(
      { installed: ["claude", "codex"], activePreferred: "codex", customAgents: [custom] },
      run(),
    );
    expect(actions.map((a) => a.id)).toEqual([
      "pick-codex",
      "pick-claude",
      "pick-custom-審查",
      "pick-install-agy",
    ]);
  });

  it("沒裝的只打好安裝指令，不當成啟動", () => {
    const h = run();
    agentPaletteActions({ installed: [], activePreferred: "claude", customAgents: [] }, h)[0].run();
    expect(h.installAgent).toHaveBeenCalledWith("claude");
    expect(h.agentAction).not.toHaveBeenCalled();
  });
});

describe("duplicatePaletteActions", () => {
  it("同資料夾與 worktree 兩種", () => {
    const duplicate = vi.fn();
    for (const action of duplicatePaletteActions(duplicate)) action.run();
    expect(duplicate.mock.calls).toEqual([["same"], ["worktree"]]);
  });
});
