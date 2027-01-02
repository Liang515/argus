import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, message, open } from "@tauri-apps/plugin-dialog";
import type { Update } from "@tauri-apps/plugin-updater";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CommandPalette } from "./components/CommandPalette";
import { EmptyStage } from "./components/EmptyStage";
import { RecapPanel } from "./components/RecapPanel";
import { ShortcutHelp } from "./components/ShortcutHelp";
import { Sidebar } from "./components/Sidebar";
import { TabBar } from "./components/TabBar";
import { TerminalHost } from "./components/TerminalHost";
import { useAttention } from "./hooks/useAttention";
import { useSidebar } from "./hooks/useSidebar";
import { type ActivityState, applyActivity, EMPTY_ACTIVITY } from "./lib/activity";
import {
  AGENT_IDS,
  AGENTS,
  type AgentId,
  type AgentIntent,
  agentStep,
  buttonMode,
  isAgentId,
  preferredAgent,
} from "./lib/agents";
import { findCollisions } from "./lib/collision";
import { type CustomAgent, parseCustomAgents } from "./lib/customAgents";
import { nextFontSize } from "./lib/fontSize";
import { pushRecent } from "./lib/fuzzy";
import { type HandoffPhase, isHandoffPrompt } from "./lib/handoff";
import { type Lang, lang, setLang, t, translateError } from "./lib/i18n";
import {
  agentPaletteActions,
  duplicatePaletteActions,
  mainPaletteActions,
} from "./lib/paletteActions";
import { pastedPaths } from "./lib/pastePaths";
import { isMac } from "./lib/platform";
import { loadFontSize, loadThemePref, saveFontSize, saveThemePref } from "./lib/preferences";
import {
  type EditorInfo,
  loadPreferredEditor,
  openIn,
  pickEditor,
  savePreferredEditor,
} from "./lib/project";
import { mergeRecaps, noteActivity, noteStatus, type ProjectRecap, parseRecaps } from "./lib/recap";
import { markSeen, type Reply, type SeenReplies } from "./lib/replies";
import {
  addReviewMark,
  currentReviewTarget,
  existingTabReviewAction,
  PENDING_REVIEW_TTL_MS,
  type PendingReview,
  pendingReviewStep,
  ReviewBlockedError,
  type ReviewDestination,
  type ReviewMarks,
  rankReviewTargets,
  reviewLaunchAgents,
  reviewLaunchCommand,
  reviewPrompt,
} from "./lib/review";
import { TIGHT_WIDTH } from "./lib/sidebar";
import { type ClaudeStatus, keepsBackground } from "./lib/status";
import { advanceHandoff, beginHandoff, closeTabTurn, omitKey } from "./lib/tabState";
import {
  activeAfterClose,
  insertAfter,
  insertByProject,
  moveTab,
  resolveSelect,
  shortcutAction,
  type Tab,
  tabLabels,
} from "./lib/tabs";
import {
  setDefaultFontSize,
  setDefaultTerminalTheme,
  TerminalSession,
} from "./lib/terminalSession";
import {
  applyUi,
  BUILT_IN,
  isLight,
  type Theme,
  type ThemeId,
  themeFromTerminal,
} from "./lib/themes";
import { findUpdate, installAndRelaunch, UPDATE_CHECK_MS } from "./lib/updates";

interface Workspace {
  tabs: Tab[];
  activeId: string | null;
  recent: string[];
}

const BRANCH_REFRESH_MS = 5000;
const STALE_CHECK_MS = 2000;
const DETECT_THROTTLE_MS = 5000;
const DETECT_RELAXED_MS = 60_000;
/** 近況紀錄變動後多久存檔：agent 連續動作時不要每一步都寫檔。 */
const RECAP_SAVE_DELAY_MS = 1500;
/** 有撞檔警示時多久重算一次，讓超過時間窗的警示自己熄掉 */
const COLLISION_TICK_MS = 60 * 1000;
/** 為審查啟動的 agent 亮待命燈後，等輸入框畫好再填入審查指令。 */
const REVIEW_FILL_DELAY_MS = 500;

/** 「跟隨終端機」讀不到設定時（沒用過「終端機」等）退回 Clear Dark。 */
async function resolveTheme(id: ThemeId): Promise<Theme> {
  if (id !== "terminal-app") return BUILT_IN[id];
  const colors = await invoke<Record<string, string> | null>("terminal_app_theme").catch(
    () => null,
  );
  return colors ? themeFromTerminal(colors) : BUILT_IN["clear-dark"];
}

type PaletteKind = "all" | "duplicate" | "agents";

export default function App() {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [branches, setBranches] = useState<Record<string, string | null>>({});
  const [statuses, setStatuses] = useState<Record<string, ClaudeStatus>>({});
  const [runningAgents, setRunningAgents] = useState<Record<string, AgentId>>({});
  // 各分頁上一輪回覆結束後還在背景執行的工作（燈號旁的小黃點）
  const [background, setBackground] = useState<Record<string, string[]>>({});
  const [activities, setActivities] = useState<Record<string, ActivityState>>({});
  // 每個專案（路徑）收到新回覆的次數，側欄「回覆」據此重新讀檔
  const [replySignals, setReplySignals] = useState<Record<string, number>>({});
  // 每個專案的「對話」看到第幾則（側欄綠點）
  const [seenReplies, setSeenReplies] = useState<SeenReplies>({});
  const noteRepliesSeen = useCallback(
    (path: string, signal: number) => setSeenReplies((prev) => markSeen(prev, path, signal)),
    [],
  );
  // 為了審查而啟動 agent 的分頁：等它亮待命燈再把審查指令填進輸入框
  const pendingReviews = useRef(new Map<string, PendingReview>());
  // 哪些回覆送去哪個分頁審查過（側欄「已送審」小字）
  const [reviewMarks, setReviewMarks] = useState<ReviewMarks>({});
  const markReviewed = useCallback((replyId: string, tabId: string, agent: AgentId) => {
    setReviewMarks((prev) => addReviewMark(prev, replyId, { tabId, agent, at: Date.now() }));
  }, []);
  // 撞檔警示：每次重算都用當下時間；clock 只是讓警示在沒有新動作時也能到時熄掉
  const [clock, setClock] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: clock 只用來觸發重算
  const collisions = useMemo(() => findCollisions(activities, Date.now()), [activities, clock]);
  const hasCollisions = Object.keys(collisions).length > 0;
  useEffect(() => {
    if (!hasCollisions) return;
    const timer = setInterval(() => setClock((c) => c + 1), COLLISION_TICK_MS);
    return () => clearInterval(timer);
  }, [hasCollisions]);
  // 正在交接的分頁（送出了交接指令，還沒清除或取消）
  const [handoffs, setHandoffs] = useState<Record<string, HandoffPhase>>({});
  const [installed, setInstalled] = useState<AgentId[]>(["claude"]);
  // 有安裝的編輯器；null 表示還沒偵測完
  const [editors, setEditors] = useState<EditorInfo[] | null>(null);
  const [customAgents, setCustomAgents] = useState<CustomAgent[]>([]);
  // 介面語言；改了之後整個畫面重畫，t() 就會用新的語言
  const [uiLang, setUiLang] = useState<Lang>(lang);
  const switchLang = useCallback((next: Lang) => {
    setLang(next);
    setUiLang(next);
  }, []);
  // ~/.argus/agents.json 很小，每次打開選單、切回 Argus 都重讀，改了馬上生效
  const loadCustomAgents = useCallback(() => {
    void invoke<string | null>("read_custom_agents")
      .then((text) => setCustomAgents(text ? parseCustomAgents(text) : []))
      .catch(() => {});
  }, []);
  useEffect(() => {
    loadCustomAgents();
    window.addEventListener("focus", loadCustomAgents);
    return () => window.removeEventListener("focus", loadCustomAgents);
  }, [loadCustomAgents]);
  const [editorId, setEditorId] = useState(loadPreferredEditor);
  const editor = pickEditor(editorId, editors ?? []);
  const chooseEditor = useCallback((id: string) => {
    setEditorId(id);
    savePreferredEditor(id);
  }, []);
  const detectRef = useRef<(force?: boolean) => void>(() => {});
  const [update, setUpdate] = useState<Update | null>(null);
  const [updating, setUpdating] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [windowFocused, setWindowFocused] = useState(() => document.hasFocus());
  const [recent, setRecent] = useState<string[]>([]);
  // all：一般切換器；duplicate：⌘⇧T 選擇怎麼在同專案再開分頁；agents：⌘⇧A 選 agent
  const [palette, setPalette] = useState<PaletteKind | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [recapOpen, setRecapOpen] = useState(false);
  const [recaps, setRecaps] = useState<ProjectRecap[]>([]);
  const [recapLoaded, setRecapLoaded] = useState(false);
  const recapLoadedRef = useRef(false);
  recapLoadedRef.current = recapLoaded;
  const {
    sidebar,
    sidebarOpen,
    windowWidth,
    width: effectiveSidebarWidth,
    setWidth: setSidebarWidth,
    resetWidth: resetSidebarWidth,
    flip: flipSidebar,
  } = useSidebar();
  const [themeId, setThemeId] = useState<ThemeId>(loadThemePref);
  const [fontSize, setFontSize] = useState(loadFontSize);
  // 背景是淺色時，側欄的 Markdown 與 Git 狀態要換成深色字
  const [lightUi, setLightUi] = useState(false);
  const sessions = useRef(new Map<string, TerminalSession>());
  const stageRef = useRef<HTMLDivElement>(null);
  // 已經寫進 recap.json 的內容；一樣就不重寫（例如剛讀完檔）
  const savedRecaps = useRef<string | null>(null);
  const overlays = { palette, recapOpen, helpOpen };
  const recapPaths = useMemo(() => recaps.map((r) => r.path), [recaps]);
  const latest = useRef({ tabs, activeId, statuses, runningAgents, installed, recaps, overlays });
  latest.current = { tabs, activeId, statuses, runningAgents, installed, recaps, overlays };

  const sessionFor = useCallback((tab: Tab) => {
    let session = sessions.current.get(tab.id);
    if (!session) {
      session = new TerminalSession(
        tab.id,
        tab.path,
        (id, status, agent) => {
          const pending = pendingReviews.current.get(id);
          if (pending) {
            const step = pendingReviewStep(pending, status, agent, Date.now());
            if (step !== "wait") pendingReviews.current.delete(id);
            // agent 剛亮燈時輸入框可能還沒畫好，稍等一下再填
            if (step === "fill") {
              window.setTimeout(() => {
                if (sessions.current.get(id)?.paste(pending.prompt)) {
                  const mark = { tabId: id, agent: pending.agent, at: Date.now() };
                  setReviewMarks((prev) => addReviewMark(prev, pending.replyId, mark));
                }
              }, REVIEW_FILL_DELAY_MS);
            }
          }
          setStatuses((prev) => ({ ...prev, [id]: status }));
          setRunningAgents((prev) => ({ ...prev, [id]: agent }));
          if (!keepsBackground(status, agent)) setBackground((prev) => ({ ...prev, [id]: [] }));
          setRecaps((prev) => noteStatus(prev, tab.path, status, agent, Date.now()));
          if (status === "done" || status === "idle" || status === "off") {
            const endedAt = Date.now();
            setActivities((prev) => closeTabTurn(prev, id, endedAt));
          }
          setHandoffs((prev) => advanceHandoff(prev, id, status));
        },
        (id, event, agent) => {
          setActivities((prev) => ({
            ...prev,
            [id]: applyActivity(prev[id] ?? EMPTY_ACTIVITY, event, Date.now()),
          }));
          setRecaps((prev) => noteActivity(prev, tab.path, event, Date.now(), agent));
          if (event.k === "stop") {
            setBackground((prev) => ({ ...prev, [id]: event.background ?? [] }));
          }
          if (event.k === "stop" && event.reply) {
            setReplySignals((prev) => ({ ...prev, [tab.path]: (prev[tab.path] ?? 0) + 1 }));
          }
          if (event.k === "prompt" && isHandoffPrompt(event.text)) {
            setHandoffs((prev) => beginHandoff(prev, id));
          }
        },
      );
      sessions.current.set(tab.id, session);
    }
    return session;
  }, []);

  // 把檔案拖進視窗：在目前分頁貼上完整路徑（和 macOS「終端機」一樣），Claude Code 會讀出圖片
  useEffect(() => {
    const unlisten = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type !== "drop" || payload.paths.length === 0) return;
      const id = latest.current.activeId;
      if (id) sessions.current.get(id)?.paste(pastedPaths(payload.paths));
    });
    return () => void unlisten.then((stop) => stop());
  }, []);

  useEffect(() => {
    invoke<Workspace>("workspace_load")
      .then((ws) => {
        setTabs(ws.tabs);
        setActiveId(ws.activeId ?? ws.tabs[0]?.id ?? null);
        setRecent(ws.recent ?? []);
      })
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);

  useEffect(() => {
    if (!loaded) return;
    invoke("workspace_save", { workspace: { tabs, activeId, recent } }).catch(() => {});
  }, [tabs, activeId, recent, loaded]);

  // 讀檔失敗（例如找不到家目錄）就整次不存，避免用空清單蓋掉舊紀錄
  useEffect(() => {
    invoke<string | null>("recap_load")
      .then((json) => {
        // 沒有存檔時當成已存了空清單，沒有紀錄就不建檔
        savedRecaps.current = json ?? "[]";
        setRecaps((prev) => mergeRecaps(parseRecaps(json), prev));
        setRecapLoaded(true);
      })
      .catch(() => {});
  }, []);

  const saveRecaps = useCallback(() => {
    const json = JSON.stringify(latest.current.recaps);
    if (json === savedRecaps.current) return Promise.resolve();
    savedRecaps.current = json;
    return invoke("recap_save", { json }).catch(() => {
      savedRecaps.current = null;
    });
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: recaps 一變就重新排程存檔，內容由 saveRecaps 從 latest 讀
  useEffect(() => {
    if (!recapLoaded) return;
    const timer = setTimeout(() => void saveRecaps(), RECAP_SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [recaps, recapLoaded, saveRecaps]);

  // 偵測裝了哪些 agent 與編輯器。切回視窗時重新偵測，照著提示裝好後回來就能直接用；
  // 全部都裝了就不再偵測（偵測要啟動一次使用者的 shell）
  useEffect(() => {
    let last = 0;
    let complete = false;
    let hasAgent = false;
    // force：打開 agent 選單時，不受節流限制，剛裝好的 agent 才會馬上出現
    const detect = (force = false) => {
      // 已經有 agent 可用時不急著知道新裝的，拉長間隔省得一直啟動 shell
      const interval = force
        ? DETECT_THROTTLE_MS
        : hasAgent
          ? DETECT_RELAXED_MS
          : DETECT_THROTTLE_MS;
      if (complete || Date.now() - last < interval) return;
      last = Date.now();
      Promise.all([
        invoke<string[]>("detect_agents").then((found) => found.filter(isAgentId)),
        invoke<{ installed: EditorInfo[]; total: number }>("detect_apps"),
      ])
        .then(([agents, editors]) => {
          setInstalled(agents);
          setEditors(editors.installed);
          hasAgent = agents.length > 0;
          complete =
            agents.length === AGENT_IDS.length && editors.installed.length === editors.total;
        })
        .catch(() => {});
    };
    detectRef.current = detect;
    detect();
    const onFocus = () => detect();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  // ⌘Q 或關視窗：後端先擋下來問這裡。有程式在跑的分頁就確認，否則直接結束
  useEffect(() => {
    // 對話框開著時又按 ⌘Q 或紅色按鈕，不要再疊一個
    let asking = false;
    const unlisten = listen("quit-requested", async () => {
      if (asking) return;
      asking = true;
      try {
        const ids = latest.current.tabs.map((tab) => tab.id);
        const busy = await Promise.all(
          ids.map((id) => invoke<boolean>("pty_is_busy", { id }).catch(() => false)),
        );
        const count = busy.filter(Boolean).length;
        const ok =
          count === 0 ||
          (await ask(t("app.quitBusy", { count }), {
            title: t("app.quitTitle"),
            kind: "warning",
            okLabel: t("app.quitOk"),
            cancelLabel: t("app.cancel"),
          }));
        // 還在等存檔的近況先寫進去，否則最後幾秒的動作會漏掉
        if (ok && recapLoadedRef.current) await saveRecaps();
        await invoke(ok ? "confirm_quit" : "cancel_quit");
      } finally {
        asking = false;
      }
    });
    return () => void unlisten.then((f) => f());
  }, [saveRecaps]);

  // 點了系統通知：切到發通知的分頁（已關掉就只切回視窗）
  useEffect(() => {
    const unlisten = listen<string>("notification-clicked", ({ payload }) => {
      if (latest.current.tabs.some((tab) => tab.id === payload)) setActiveId(payload);
    });
    return () => void unlisten.then((f) => f());
  }, []);

  // 檢查新版：啟動時一次，之後每 6 小時。只看正式發佈的版本（草稿不會推送）
  useEffect(() => {
    const run = () => void findUpdate().then((found) => found && setUpdate(found));
    run();
    const timer = setInterval(run, UPDATE_CHECK_MS);
    return () => clearInterval(timer);
  }, []);

  // 全螢幕時 macOS 紅綠燈會隱藏，分頁列不用再預留左側空間
  useEffect(() => {
    const win = getCurrentWindow();
    const update = () => {
      win
        .isFullscreen()
        .then(setFullscreen)
        .catch(() => {});
    };
    update();
    const unlisten = win.onResized(update);
    return () => void unlisten.then((f) => f());
  }, []);

  // agy 沒有結束事件、Claude 也可能當掉：shell 已回到前景就把殘留的燈號清掉
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.hidden) return;
      for (const [id, status] of Object.entries(latest.current.statuses)) {
        if (status === "off") continue;
        invoke<boolean>("pty_is_busy", { id })
          .then((busy) => {
            if (!busy) sessions.current.get(id)?.clearStaleStatus();
          })
          .catch(() => {});
      }
    }, STALE_CHECK_MS);
    return () => clearInterval(timer);
  }, []);

  // 字體大小：所有分頁一起變，新分頁也用這個大小，並記住
  useEffect(() => {
    setDefaultFontSize(fontSize);
    for (const s of sessions.current.values()) s.setFontSize(fontSize);
    saveFontSize(fontSize);
  }, [fontSize]);

  // 套用配色：外框的 CSS 變數、新分頁的預設、已開的分頁都換掉，並記住選擇
  useEffect(() => {
    let cancelled = false;
    void resolveTheme(themeId).then((theme) => {
      if (cancelled) return;
      applyUi(theme.ui);
      setLightUi(isLight(theme.ui.bg));
      setDefaultTerminalTheme(theme.terminal);
      for (const s of sessions.current.values()) s.setTheme(theme.terminal);
    });
    saveThemePref(themeId);
    return () => {
      cancelled = true;
    };
  }, [themeId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: sidebarOpen 只用來觸發重新排版
  useEffect(() => {
    // 側欄開關會改變終端機寬度
    requestAnimationFrame(() => {
      for (const s of sessions.current.values()) s.fit();
    });
  }, [sidebarOpen]);

  useEffect(() => {
    const unlisten = listen<{ id: string }>("pty-exit", (e) => {
      sessions.current.get(e.payload.id)?.handleExit();
    });
    return () => void unlisten.then((f) => f());
  }, []);

  // Windows 的 hook 經 named pipe 回報，後端轉成這個事件（macOS 的走終端機輸出）
  useEffect(() => {
    const unlisten = listen<{ id: string; osc: string[] }>("argus-hook", (e) => {
      const session = sessions.current.get(e.payload.id);
      for (const osc of e.payload.osc) session?.handleHookOsc(osc);
    });
    return () => void unlisten.then((f) => f());
  }, []);

  useEffect(() => {
    const refresh = async () => {
      const entries = await Promise.all(
        tabs.map(
          async (t) => [t.id, await invoke<string | null>("git_branch", { path: t.path })] as const,
        ),
      );
      setBranches(Object.fromEntries(entries));
    };
    void refresh();
    // 視窗縮到最小或被蓋住時不輪詢，省電
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, BRANCH_REFRESH_MS);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [tabs]);

  // 只有目前分頁、且視窗在前景時閃游標；同步記錄視窗是否在前景（供背景通知與 Dock 紅點使用）
  useEffect(() => {
    const update = () => {
      const focused = document.hasFocus();
      setWindowFocused(focused);
      for (const [id, s] of sessions.current) s.setBlink(focused && id === activeId);
    };
    update();
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    return () => {
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
    };
  }, [activeId]);

  useEffect(() => {
    if (!activeId) return;
    const frame = requestAnimationFrame(() => {
      const session = sessions.current.get(activeId);
      session?.fit();
      session?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [activeId]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      // 目前分頁在 ResizeObserver 裡同步 fit＋重繪：趕在這一幀合成前對齊新寬度與 WebGL 畫布，
      // 避免側欄收合／展開時先閃過一幀被橫向拉長或壓縮的舊畫面；背景分頁留到下一幀調整。
      const active = latest.current.activeId;
      if (active) sessions.current.get(active)?.fit();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const current = latest.current.activeId;
        for (const [id, s] of sessions.current) {
          if (id !== current) s.fit();
        }
      });
    });
    observer.observe(stage);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  /** 已開過就切過去，否則開新分頁。 */
  const openDir = useCallback((dir: string) => {
    setRecent((prev) => pushRecent(prev, dir));
    const existing = latest.current.tabs.find((t) => t.path === dir);
    if (existing) {
      setActiveId(existing.id);
      return;
    }
    const tab = { id: crypto.randomUUID(), path: dir };
    setTabs((prev) => [...prev, tab]);
    setActiveId(tab.id);
  }, []);

  const addTab = useCallback(async () => {
    const dir = await open({ directory: true, multiple: false, title: t("app.pickFolder") });
    if (typeof dir !== "string") return;
    // 按「＋」就是要開新的：專案已經開著也再開一個分頁，不切回舊的（那是 ⌘K 的工作）
    const tab: Tab = { id: crypto.randomUUID(), path: dir };
    setRecent((prev) => pushRecent(prev, dir));
    setTabs((prev) => insertByProject(prev, tab));
    setActiveId(tab.id);
  }, []);

  const openTypedPath = useCallback(
    async (input: string) => {
      const dir = await invoke<string | null>("resolve_dir", { path: input }).catch(() => null);
      if (!dir) return false;
      openDir(dir);
      return true;
    },
    [openDir],
  );

  /** 在來源分頁右邊開新分頁並切過去，同專案的分頁排在一起。 */
  const insertTabAfter = useCallback((source: Tab, path: string, agent?: AgentId) => {
    const tab: Tab = { id: crypto.randomUUID(), path, ...(agent && { agent }) };
    setTabs((prev) => insertAfter(prev, source.id, tab));
    setActiveId(tab.id);
    return tab;
  }, []);

  /** 在目前專案再開一個分頁：同資料夾，或新的 git worktree。 */
  const duplicateTab = useCallback(
    async (mode: "same" | "worktree") => {
      const { tabs: current, activeId: active } = latest.current;
      const source = current.find((t) => t.id === active);
      if (!source) return;
      let path = source.path;
      if (mode === "worktree") {
        try {
          path = await invoke<string>("create_worktree", { path: source.path });
        } catch (err) {
          await message(translateError(err), { title: t("app.worktreeFailed"), kind: "error" });
          return;
        }
        setRecent((prev) => pushRecent(prev, path));
      }
      insertTabAfter(source, path);
    },
    [insertTabAfter],
  );

  /** 等 overlay 移除後把焦點還給終端機；期間又開了別的面板（例如從 ⌘K 開近況）就不搶。 */
  const refocusTerminal = useCallback(() => {
    requestAnimationFrame(() => {
      const { activeId: active, overlays: o } = latest.current;
      if (active && o.palette === null && !o.recapOpen && !o.helpOpen) {
        sessions.current.get(active)?.focus();
      }
    });
  }, []);

  const closePalette = useCallback(() => {
    setPalette(null);
    refocusTerminal();
  }, [refocusTerminal]);

  const closeTab = useCallback(async (id: string) => {
    const busy = await invoke<boolean>("pty_is_busy", { id }).catch(() => false);
    if (
      busy &&
      !(await ask(t("app.closeBusy"), {
        title: t("app.closeTab"),
        kind: "warning",
        okLabel: t("app.closeOk"),
        cancelLabel: t("app.cancel"),
      }))
    ) {
      return;
    }
    sessions.current.get(id)?.dispose();
    sessions.current.delete(id);
    const { tabs: current, activeId: active } = latest.current;
    setTabs(current.filter((t) => t.id !== id));
    setStatuses((prev) => omitKey(prev, id));
    setActivities((prev) => omitKey(prev, id));
    setHandoffs((prev) => omitKey(prev, id));
    pendingReviews.current.delete(id);
    setActiveId(activeAfterClose(current, id, active));
  }, []);

  /**
   * 啟動／接續 agent，或在閒置的 agent 裡新對話／切換對話。
   * 分頁被占用時明確選了 agent，就在右邊開一個同資料夾的新分頁執行。
   * 在這個分頁啟動時，選的 agent 會記成這個分頁的預設。
   */
  const agentAction = useCallback(
    async (intent: AgentIntent, chosen?: AgentId) => {
      const { activeId: active, tabs: current, statuses: st, runningAgents: ra } = latest.current;
      const session = active ? sessions.current.get(active) : undefined;
      const tab = current.find((t) => t.id === active);
      if (!session || !active || !tab) return;
      const busy = await invoke<boolean>("pty_is_busy", { id: session.id }).catch(() => false);
      let status = st[active] ?? "off";
      if (status !== "off" && !busy) {
        // 燈號殘留（agent 其實已經結束），當成沒有 agent 處理
        session.clearStaleStatus();
        status = "off";
      }
      const preferred = preferredAgent(tab.agent, latest.current.installed);
      const step = agentStep(status, ra[active] ?? "claude", busy, intent, chosen, preferred);
      if (step.kind === "shell") {
        if (chosen && tab.agent !== chosen) {
          setTabs((prev) => prev.map((t) => (t.id === active ? { ...t, agent: chosen } : t)));
        }
        session.launched(chosen ?? preferred);
        if (intent === "resume" && (chosen ?? preferred) === "claude") session.watchResume();
        session.run(step.command);
      } else if (step.kind === "agent") session.run(step.command);
      else if (step.kind === "new-tab") {
        const created = insertTabAfter(tab, tab.path, step.agent);
        const target = sessionFor(created);
        target.launched(step.agent);
        if (intent === "resume" && step.agent === "claude") target.watchResume();
        target.runWhenReady(step.command);
      } else session.focus();
    },
    [sessionFor, insertTabAfter],
  );

  /**
   * ⌘K 的交接：替使用者送出交接指令，之後和自己打「交接」一樣由 hook 回報的訊息接手。
   * 寫完後分頁列會出現「清除對話」，一定要使用者按了才送 /clear（讓人先看過交接內容，漏寫還能補）。
   * 送的是一句話而不是 /handoff：沒有 handoff skill 的人也能照專案的交接規則做。
   */
  const startHandoff = useCallback(async () => {
    const { activeId: active, statuses: st, runningAgents: ra } = latest.current;
    const session = active ? sessions.current.get(active) : undefined;
    if (!session || !active) return;
    const busy = await invoke<boolean>("pty_is_busy", { id: session.id }).catch(() => false);
    if (!busy || buttonMode(st[active] ?? "off", ra[active] ?? "claude") !== "session") return;
    session.run(t("agent.handoffPrompt"));
  }, []);

  const cancelHandoff = useCallback(() => {
    const active = latest.current.activeId;
    if (active) setHandoffs((prev) => omitKey(prev, active));
    refocusTerminal();
  }, [refocusTerminal]);

  /** 交接後清除：Claude 與 agy 先留記號，清除後的新對話才會被提醒先讀 HANDOFF.md（見 handoff.rs）。 */
  const clearAfterHandoff = useCallback(async () => {
    const { activeId: active, runningAgents: ra } = latest.current;
    if (!active) return;
    setHandoffs((prev) => omitKey(prev, active));
    const agent = ra[active] ?? "claude";
    if (agent === "claude" || agent === "agy") {
      await invoke("handoff_mark", { id: active, agent }).catch(() => {});
    }
    await agentAction("new");
  }, [agentAction]);

  /** 自訂指令：分頁空著就在這裡打，被占用就在右邊開新分頁，和內建 agent 一樣。 */
  const customAction = useCallback(
    async (agent: CustomAgent) => {
      const { activeId: active, tabs: current, statuses: st } = latest.current;
      const session = active ? sessions.current.get(active) : undefined;
      const tab = current.find((t) => t.id === active);
      if (!session || !active || !tab) return;
      const busy = await invoke<boolean>("pty_is_busy", { id: session.id }).catch(() => false);
      if (!busy) {
        if ((st[active] ?? "off") !== "off") session.clearStaleStatus();
        if (agent.base) session.launched(agent.base);
        session.run(agent.command);
        return;
      }
      const target = sessionFor(insertTabAfter(tab, tab.path));
      if (agent.base) target.launched(agent.base);
      target.runWhenReady(agent.command);
    },
    [sessionFor, insertTabAfter],
  );

  const editCustomAgents = useCallback(() => {
    void invoke("edit_custom_agents", { lang }).catch(async (err) => {
      await message(t("custom.editFailed", { err: translateError(err) }), {
        title: t("open.failedTitle"),
        kind: "error",
      });
    });
  }, []);

  const onAgentMenuOpen = useCallback(() => {
    detectRef.current(true);
    loadCustomAgents();
  }, [loadCustomAgents]);

  /** 在目前分頁右邊開新分頁，打好官方安裝指令，讓使用者確認後按 Enter。 */
  const installAgent = useCallback(
    (agent: AgentId) => {
      const { tabs: current, activeId: active } = latest.current;
      const tab = current.find((t) => t.id === active);
      if (!tab) return;
      const created = insertTabAfter(tab, tab.path);
      sessionFor(created).typeWhenReady(AGENTS[agent].installCommand);
    },
    [insertTabAfter, sessionFor],
  );

  /** 更新會重開 Argus：有分頁在跑程式時先確認（和 ⌘Q 一樣的考量）。 */
  const applyUpdate = useCallback(async () => {
    if (!update || updating) return;
    const ids = latest.current.tabs.map((tab) => tab.id);
    const busy = await Promise.all(
      ids.map((id) => invoke<boolean>("pty_is_busy", { id }).catch(() => false)),
    );
    const count = busy.filter(Boolean).length;
    if (
      count > 0 &&
      !(await ask(t("update.busy", { count }), {
        title: t("update.title", { version: update.version }),
        kind: "warning",
        okLabel: t("update.ok"),
        cancelLabel: t("app.cancel"),
      }))
    ) {
      return;
    }
    setUpdating(true);
    try {
      await installAndRelaunch(update);
    } catch (err) {
      setUpdating(false);
      await message(String(err), { title: t("update.failed"), kind: "error" });
    }
  }, [update, updating]);

  const closeRecap = useCallback(() => {
    setRecapOpen(false);
    refocusTerminal();
  }, [refocusTerminal]);

  /** 近況裡選了專案：有開著的分頁就切過去，否則重新開一個（資料夾不在了回傳 false）。 */
  const openRecap = useCallback(
    async (path: string, tabId: string | null) => {
      if (!tabId) return openTypedPath(path);
      setActiveId(tabId);
      return true;
    },
    [openTypedPath],
  );

  const closeHelp = useCallback(() => {
    setHelpOpen(false);
    refocusTerminal();
  }, [refocusTerminal]);

  /** 面板一次只開一個：開新的就關掉其他的。 */
  const showOverlay = useCallback((kind: PaletteKind | "recap" | "help") => {
    setPalette(kind === "recap" || kind === "help" ? null : kind);
    setRecapOpen(kind === "recap");
    setHelpOpen(kind === "help");
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const action = shortcutAction(e);
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      const { tabs: current, activeId: active } = latest.current;
      const {
        palette: openPalette,
        recapOpen: openRecapPanel,
        helpOpen: openHelp,
      } = latest.current.overlays;
      if (action.type === "palette") {
        if (openPalette) closePalette();
        else showOverlay("all");
      } else if (action.type === "recap") {
        if (openRecapPanel) closeRecap();
        else showOverlay("recap");
      } else if (action.type === "duplicate") {
        if (active) showOverlay("duplicate");
      } else if (action.type === "agents") {
        if (openPalette === "agents") closePalette();
        else if (active) {
          onAgentMenuOpen();
          showOverlay("agents");
        }
      } else if (action.type === "help") {
        if (openHelp) closeHelp();
        else showOverlay("help");
      } else if (action.type === "move") {
        const index = current.findIndex((t) => t.id === active);
        if (active && index !== -1) setTabs((prev) => moveTab(prev, active, index + action.delta));
      } else if (action.type === "zoom") {
        const delta = action.delta;
        setFontSize((size) => nextFontSize(size, delta));
      } else if (action.type === "sidebar") flipSidebar();
      else if (action.type === "new") void addTab();
      else if (action.type === "close") {
        if (active) void closeTab(active);
      } else {
        const next = resolveSelect(current, active, action);
        if (next) setActiveId(next);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    addTab,
    closeTab,
    closePalette,
    closeRecap,
    closeHelp,
    showOverlay,
    flipSidebar,
    onAgentMenuOpen,
  ]);

  const activeTab = tabs.find((t) => t.id === activeId);
  const labels = useMemo(() => tabLabels(tabs), [tabs]);
  useAttention({ tabs, statuses, activeId, windowFocused, runningAgents, labels });
  const activeStatus = activeId ? (statuses[activeId] ?? "off") : "off";
  const activeRunning = activeId ? (runningAgents[activeId] ?? "claude") : "claude";
  const activePreferred = preferredAgent(activeTab?.agent, installed);
  const activeHandoff = activeId ? handoffs[activeId] : undefined;
  const reviewTargets = useMemo(
    () =>
      activeTab
        ? rankReviewTargets(tabs, activeTab, labels, statuses, runningAgents, installed)
        : [],
    [activeTab, tabs, labels, statuses, runningAgents, installed],
  );
  const reviewCurrent = useMemo(
    () =>
      activeTab
        ? currentReviewTarget(activeTab, labels, statuses, runningAgents, installed)
        : undefined,
    [activeTab, labels, statuses, runningAgents, installed],
  );
  const reviewNewAgents = useMemo(() => reviewLaunchAgents(installed), [installed]);
  /**
   * 送去審查：先把回覆寫成暫存檔。目標分頁有 agent 在跑就直接填入；
   * 沒有（off）或要開新分頁時先啟動 agent；Codex 用 CLI 初始提示詞開始審查，其他 agent 等待待命燈再填入。
   */
  const sendForReview = useCallback(
    async (reply: Reply, dest: ReviewDestination) => {
      const { activeId: fromId, tabs: current, statuses: st, installed: inst } = latest.current;
      const source = current.find((t) => t.id === fromId);
      if (!source) return;
      const existing = dest.kind === "tab" ? current.find((t) => t.id === dest.tabId) : undefined;
      if (dest.kind === "tab" && !existing) return;
      // 要先啟動的 agent：開新分頁，或目標分頁沒有 agent 在跑
      let launch: AgentId | null = dest.kind === "new" ? dest.agent : null;
      // 不用啟動時，實際收到指令的 agent
      let receiver: AgentId = (existing && latest.current.runningAgents[existing.id]) ?? "claude";
      if (existing && (st[existing.id] ?? "off") === "off") {
        // 分頁正在跑別的程式（例如 vim）時不打斷它；但若確認前景其實是還沒亮燈的 agent
        // （例如窄視窗剛開的 agy，或尚未完成第一輪的 Codex），仍可直接貼進輸入框當草稿。
        const busy = await invoke<boolean>("pty_is_busy", { id: existing.id }).catch(() => false);
        const fg = busy
          ? await invoke<string | null>("pty_foreground_agent", { id: existing.id }).catch(
              () => null,
            )
          : null;
        const action = existingTabReviewAction("off", busy, isAgentId(fg) ? fg : null);
        if (action === "blocked") throw new ReviewBlockedError(t("reply.reviewBusy"));
        if (isAgentId(fg)) receiver = fg;
        if (action === "launch") launch = preferredAgent(existing.agent, inst);
      }
      const filePath = await invoke<string>("reply_write_temp", { text: reply.text });
      const prompt = reviewPrompt(filePath, reply);
      const target = existing ?? insertTabAfter(source, source.path, launch ?? undefined);
      setActiveId(target.id);
      const session = sessionFor(target);
      // 送給目前分頁時 activeId 沒變，不會觸發切換分頁的聚焦；從側欄選單點完要把焦點還給終端機
      if (target.id === fromId) requestAnimationFrame(() => session.focus());
      if (launch) {
        if (launch === "codex") {
          session.launched(launch, true);
          session.runWhenReady(reviewLaunchCommand(launch, filePath, !isMac, reply), () =>
            markReviewed(reply.id, target.id, "codex"),
          );
          return;
        }
        session.launched(launch);
        pendingReviews.current.set(target.id, {
          replyId: reply.id,
          prompt,
          agent: launch,
          expiresAt: Date.now() + PENDING_REVIEW_TTL_MS,
        });
        session.runWhenReady(reviewLaunchCommand(launch, filePath, !isMac));
        return;
      }
      // 已執行中的 agent：先重算寬度，再把指令填入輸入框；不按 Enter，由使用者確認送出。
      requestAnimationFrame(() => {
        session.fit();
        if (session.paste(prompt)) markReviewed(reply.id, target.id, receiver);
      });
    },
    [insertTabAfter, sessionFor, markReviewed],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: uiLang 只用來在切換語言後重算文字
  const duplicateActions = useMemo(
    () => duplicatePaletteActions((mode) => void duplicateTab(mode)),
    [duplicateTab, uiLang],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: uiLang 只用來在切換語言後重算文字
  const agentActions = useMemo(
    () =>
      agentPaletteActions(
        { installed, activePreferred, customAgents },
        {
          agentAction: (intent, agent) => void agentAction(intent, agent),
          customAction: (agent) => void customAction(agent),
          installAgent,
        },
      ),
    [installed, activePreferred, customAgents, agentAction, customAction, installAgent, uiLang],
  );

  const paletteActions = useMemo(
    () =>
      mainPaletteActions(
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
        },
        {
          flipSidebar,
          showOverlay,
          editCustomAgents,
          switchLang,
          zoom: (delta) => setFontSize((n) => nextFontSize(n, delta)),
          pickTheme: setThemeId,
          chooseEditor,
          openIn: (path, target, label) => void openIn(path, target, label),
          agentAction: (intent, agent) => void agentAction(intent, agent),
          customAction: (agent) => void customAction(agent),
          startHandoff: () => void startHandoff(),
          clearAfterHandoff: () => void clearAfterHandoff(),
          cancelHandoff,
          closeTab: (id) => void closeTab(id),
        },
      ),
    [
      activeTab,
      editors,
      chooseEditor,
      customAgents,
      customAction,
      editCustomAgents,
      uiLang,
      switchLang,
      activeStatus,
      activeRunning,
      activeHandoff,
      startHandoff,
      clearAfterHandoff,
      cancelHandoff,
      installed,
      sidebarOpen,
      flipSidebar,
      themeId,
      agentAction,
      closeTab,
      duplicateActions,
      showOverlay,
    ],
  );
  return (
    <div className="flex h-full flex-col">
      <TabBar
        tabs={tabs}
        activeId={activeId}
        labels={labels}
        branches={branches}
        statuses={statuses}
        runningAgents={runningAgents}
        background={background}
        collisions={collisions}
        preferredAgent={activePreferred}
        installed={installed}
        fullscreen={fullscreen}
        onSelect={setActiveId}
        onMove={(id, toIndex) => setTabs((prev) => moveTab(prev, id, toIndex))}
        onClose={(id) => void closeTab(id)}
        onAdd={() => void addTab()}
        onHelp={() => showOverlay("help")}
        onAgent={(intent, agent) => void agentAction(intent, agent)}
        onInstallAgent={installAgent}
        onAgentMenuOpen={onAgentMenuOpen}
        customAgents={customAgents}
        onCustomAgent={(agent) => void customAction(agent)}
        handoff={activeHandoff}
        onHandoffClear={() => void clearAfterHandoff()}
        onHandoffCancel={cancelHandoff}
        updateVersion={update?.version ?? null}
        updating={updating}
        onUpdate={() => void applyUpdate()}
        sidebarHidden={!sidebarOpen}
        compact={sidebar.narrow}
        tight={windowWidth < TIGHT_WIDTH}
        onShowSidebar={flipSidebar}
      />
      <div className="flex min-h-0 flex-1">
        <main ref={stageRef} className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
          {tabs.map((tab) => (
            <TerminalHost key={tab.id} session={sessionFor(tab)} active={tab.id === activeId} />
          ))}
          {loaded && tabs.length === 0 && (
            <EmptyStage onAdd={() => void addTab()} onHome={() => void openTypedPath("~")} />
          )}
        </main>
        {sidebarOpen && activeTab && (
          <Sidebar
            tab={activeTab}
            status={statuses[activeTab.id] ?? "off"}
            editors={editors}
            editor={editor}
            onPickEditor={chooseEditor}
            activity={activities[activeTab.id] ?? EMPTY_ACTIVITY}
            replySignal={replySignals[activeTab.path] ?? 0}
            seenReplies={seenReplies}
            onRepliesSeen={noteRepliesSeen}
            reviewTargets={reviewTargets}
            reviewCurrent={reviewCurrent}
            reviewNewAgents={reviewNewAgents}
            onSendReview={sendForReview}
            reviewMarks={reviewMarks}
            tabLabels={labels}
            light={lightUi}
            width={effectiveSidebarWidth}
            onWidthChange={setSidebarWidth}
            onResetWidth={resetSidebarWidth}
            onCollapse={flipSidebar}
          />
        )}
      </div>
      {palette && (
        <CommandPalette
          key={palette}
          tabs={tabs}
          activeId={activeId}
          labels={labels}
          only={
            palette === "duplicate"
              ? { placeholder: t("app.dupPlaceholder"), actions: duplicateActions }
              : palette === "agents"
                ? { placeholder: t("app.agentPlaceholder"), actions: agentActions }
                : undefined
          }
          recent={recent}
          recapPaths={recapPaths}
          actions={paletteActions}
          statuses={statuses}
          runningAgents={runningAgents}
          background={background}
          branches={branches}
          onSelectTab={setActiveId}
          onOpenPath={openTypedPath}
          onBrowse={() => void addTab()}
          onClose={closePalette}
        />
      )}
      {recapOpen && (
        <RecapPanel
          recaps={recaps}
          tabs={tabs}
          statuses={statuses}
          runningAgents={runningAgents}
          background={background}
          branches={branches}
          onOpen={openRecap}
          onClose={closeRecap}
        />
      )}
      {helpOpen && <ShortcutHelp onClose={closeHelp} />}
    </div>
  );
}
