import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Activity,
  Check,
  ChevronDown,
  Code2,
  Download,
  FileDiff,
  FileText,
  FolderOpen,
  type LucideIcon,
  MessageSquareText,
  NotebookPen,
  PanelRightClose,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ActivityState } from "../lib/activity";
import type { AgentId } from "../lib/agents";
import { keys, lang, type MessageKey, t, translateError } from "../lib/i18n";
import {
  EDITOR_DOWNLOAD,
  type EditorInfo,
  type GitChange,
  needsHandoffProtocol,
  openIn,
  type ProjectDoc,
} from "../lib/project";
import { hasUnseenReply, type Reply, type SeenReplies } from "../lib/replies";
import type { ReviewDestination, ReviewMarks, ReviewTarget } from "../lib/review";
import { clampSidebarWidth, SIDEBAR_VIEWS, type SidebarView, toolbarLabels } from "../lib/sidebar";
import type { ClaudeStatus } from "../lib/status";
import type { Tab } from "../lib/tabs";
import { ActivityPanel } from "./ActivityPanel";
import { ChangesPanel } from "./ChangesPanel";
import { MarkdownView } from "./MarkdownView";
import { ReplyPanel } from "./ReplyPanel";

const GIT_POLL_MS = 5000;
const DEBOUNCE_MS = 300;

const VIEWS: Record<SidebarView, { label: MessageKey; icon: LucideIcon }> = {
  replies: { label: "side.tabReplies", icon: MessageSquareText },
  activity: { label: "side.tabActivity", icon: Activity },
  changes: { label: "side.tabChanges", icon: FileDiff },
  handoff: { label: "side.tabHandoff", icon: NotebookPen },
};

/** 頂列字級（和 section 的 text-[11.5px] 一致），量字寬用。 */
const TOOLBAR_FONT_PX = 11.5;
let measureContext: CanvasRenderingContext2D | null = null;

/** 這段字在頂列佔多寬（無條件進位）。 */
function textWidth(text: string): number {
  measureContext ??= document.createElement("canvas").getContext("2d");
  if (!measureContext) return 0;
  measureContext.font = `${TOOLBAR_FONT_PX}px ${getComputedStyle(document.body).fontFamily}`;
  return Math.ceil(measureContext.measureText(text).width);
}

const ICON_BUTTON =
  "flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md px-1.5 text-deck-muted hover:bg-deck-hover hover:text-deck-text";

interface Props {
  tab: Tab;
  status: ClaudeStatus;
  activity: ActivityState;
  /** 這個專案有新回覆時會變（讓「對話」重新讀檔） */
  replySignal: number;
  /** 各專案看到第幾則新回覆（放在 App：側欄收合再打開也不會忘） */
  seenReplies: SeenReplies;
  /** 使用者正在看這個專案的「對話」 */
  onRepliesSeen: (path: string, signal: number) => void;
  /** 可送去審查的其他分頁（分頁互審） */
  reviewTargets: ReviewTarget[];
  /** 目前分頁本身（在這裡審查別的分頁寫的回覆） */
  reviewCurrent?: ReviewTarget;
  /** 能開新分頁來審查的 agent */
  reviewNewAgents: AgentId[];
  onSendReview: (reply: Reply, dest: ReviewDestination) => Promise<void>;
  /** 各則回覆送去審查的紀錄 */
  reviewMarks: ReviewMarks;
  /** 分頁 id → 目前的分頁名稱 */
  tabLabels: Record<string, string>;
  /** 背景是淺色（「跟隨終端機」用了白底配色） */
  light: boolean;
  /** 有安裝的編輯器（null：還沒偵測完） */
  editors: EditorInfo[] | null;
  /** 目前選用的編輯器 */
  editor: EditorInfo | null;
  onPickEditor: (id: string) => void;
  /** 目前側欄實際寬度（已依視窗大小夾限） */
  width: number;
  onWidthChange: (width: number) => void;
  onResetWidth: () => void;
  onCollapse: () => void;
}

export function Sidebar({
  tab,
  status,
  editors,
  editor,
  onPickEditor,
  activity,
  replySignal,
  seenReplies,
  onRepliesSeen,
  reviewTargets,
  reviewCurrent,
  reviewNewAgents,
  onSendReview,
  reviewMarks,
  tabLabels,
  light,
  width,
  onWidthChange,
  onResetWidth,
  onCollapse,
}: Props) {
  const [view, setView] = useState<SidebarView>("replies");
  const [dragging, setDragging] = useState(false);
  const dragCleanup = useRef<(() => void) | null>(null);
  const { id, path } = tab;
  // undefined：載入中；null：不是 git repo
  const [changes, setChanges] = useState<GitChange[] | null | undefined>(undefined);
  // 沒在看「對話」時有新回覆（包括人在別的專案時做完的），圖示旁亮綠點
  const newReply = view !== "replies" && hasUnseenReply(seenReplies, path, replySignal);
  const editorName =
    editors?.length === 0 ? EDITOR_DOWNLOAD.label : (editor?.label ?? t("side.editor"));
  const changeCount = changes?.length ?? 0;
  const labels = toolbarLabels(
    width,
    {
      replies: textWidth(t("side.tabReplies")),
      activity: textWidth(t("side.tabActivity")),
      changes: textWidth(t("side.tabChanges")),
      handoff: textWidth(t("side.tabHandoff")),
      finder: textWidth(keys("Finder")),
      editor: textWidth(editorName),
    },
    // 至少留三位數，檔案數變動時才不會忽然展開或收合
    textWidth(` · ${Math.max(changeCount, 100)}`),
  );
  const [doc, setDoc] = useState<ProjectDoc | null>(null);
  // 全域 CLAUDE.md 有交接規則時不提示；確認前先當作有，避免按鈕閃一下
  const [globalProtocol, setGlobalProtocol] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const timers = useRef<{ doc?: number; git?: number }>({});

  const refreshGit = useCallback(async () => {
    setRefreshing(true);
    try {
      setChanges(await invoke<GitChange[] | null>("git_status", { path }));
    } catch {
      setChanges(null);
    } finally {
      setRefreshing(false);
    }
  }, [path]);

  const refreshDoc = useCallback(async () => {
    setDoc(await invoke<ProjectDoc | null>("read_project_doc", { path }).catch(() => null));
    setGlobalProtocol(await invoke<boolean>("global_handoff_protocol").catch(() => false));
  }, [path]);

  useEffect(() => {
    setChanges(undefined);
    setDoc(null);
    void refreshGit();
    void refreshDoc();
    void invoke("watch_project", { id, path }).catch(() => {});
    const debounce = (key: "doc" | "git", fn: () => void) => {
      window.clearTimeout(timers.current[key]);
      timers.current[key] = window.setTimeout(fn, DEBOUNCE_MS);
    };
    const unlisten = listen<{ id: string; doc: boolean; git: boolean }>(
      "project-changed",
      ({ payload }) => {
        if (payload.id !== id) return;
        if (payload.doc) debounce("doc", () => void refreshDoc());
        if (payload.git) debounce("git", () => void refreshGit());
      },
    );
    // 工作目錄的檔案改動不會觸發 .git 事件，所以再定期刷新
    const poll = window.setInterval(() => {
      if (!document.hidden) void refreshGit();
    }, GIT_POLL_MS);
    return () => {
      window.clearInterval(poll);
      window.clearTimeout(timers.current.doc);
      window.clearTimeout(timers.current.git);
      void unlisten.then((f) => f());
      void invoke("unwatch_project", { id }).catch(() => {});
    };
  }, [id, path, refreshGit, refreshDoc]);

  useEffect(() => {
    if (view === "replies") onRepliesSeen(path, replySignal);
  }, [view, path, replySignal, onRepliesSeen]);

  // Claude 每完成一步（狀態改變）就更新變更清單
  // biome-ignore lint/correctness/useExhaustiveDependencies: status 只用來觸發刷新
  useEffect(() => {
    void refreshGit();
  }, [status, refreshGit]);

  useEffect(() => () => dragCleanup.current?.(), []);

  const startResize = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragCleanup.current?.();
    const startX = e.clientX;
    const startWidth = width;
    let moved = false;
    const prevCursor = document.body.style.cursor;
    document.body.style.cursor = "col-resize";
    setDragging(true);

    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - startX) < 2) return;
      moved = true;
      onWidthChange(clampSidebarWidth(startWidth + (startX - ev.clientX), window.innerWidth));
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      document.body.style.cursor = prevCursor;
      setDragging(false);
      dragCleanup.current = null;
    };
    dragCleanup.current = stop;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };

  const onResizeKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      onWidthChange(clampSidebarWidth(width + 24, window.innerWidth));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      onWidthChange(clampSidebarWidth(width - 24, window.innerWidth));
    } else if (e.key === "Home") {
      e.preventDefault();
      onResetWidth();
    }
  };

  return (
    <aside
      style={{ width }}
      className="relative flex shrink-0 flex-col border-l border-deck-border bg-deck-panel text-[12.5px]"
    >
      {/* 左邊界拖曳把手：拖曳調寬，雙擊恢復依視窗比例的預設寬度 */}
      <button
        type="button"
        aria-label={t("side.resize")}
        title={t("side.resizeTitle")}
        onPointerDown={startResize}
        onDoubleClick={onResetWidth}
        onKeyDown={onResizeKeyDown}
        className="group absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize border-0 bg-transparent p-0 select-none touch-none focus-visible:outline-none"
      >
        <span
          className={`mx-auto block h-full w-0.5 transition-colors ${
            dragging
              ? "bg-deck-accent"
              : "bg-transparent group-hover:bg-deck-accent/60 group-focus-visible:bg-deck-accent"
          }`}
        />
      </button>
      {/* 頂列：左邊切換內容，右邊是「打開」類按鈕。窄的時候只有選中的分頁籤顯示字，變寬後先展開右邊，再一起展開分頁籤 */}
      <section className="flex items-center gap-0.5 border-b border-deck-border px-1.5 py-1.5 text-[11.5px]">
        {/* 多的空間平均分給四個分頁籤；設上限，側欄很寬時才不會散太開 */}
        <div className="flex max-w-[24rem] grow items-center gap-0.5">
          {SIDEBAR_VIEWS.map((v) => {
            const { label, icon: Icon } = VIEWS[v];
            const selected = view === v;
            const labeled = selected || labels.has(v);
            const count = v === "changes" ? changeCount : 0;
            const note =
              count > 0
                ? t("side.changeCount", { n: count })
                : v === "replies" && newReply
                  ? t("side.newReply")
                  : "";
            const name = note ? `${t(label)} · ${note}` : t(label);
            return (
              <button
                key={v}
                type="button"
                aria-label={name}
                aria-pressed={selected}
                title={name}
                onClick={() => setView(v)}
                className={`flex h-7 shrink-0 grow items-center justify-center whitespace-nowrap rounded-md px-1.5 ${
                  selected
                    ? "bg-deck-hover text-deck-text shadow-[inset_0_0_0_1px_var(--color-deck-border)]"
                    : "text-deck-muted hover:bg-deck-hover hover:text-deck-text"
                }`}
              >
                {/* 小圓點跟著圖示和字，不跟著變寬的按鈕邊緣 */}
                <span className="relative flex items-center gap-1">
                  <Icon size={14} className="shrink-0" />
                  {labeled && t(label)}
                  {labels.has(v) && count > 0 && ` · ${count}`}
                  {!labels.has(v) && count > 0 && (
                    <span className="absolute -top-0.5 -right-1 h-1.5 w-1.5 rounded-full bg-deck-accent" />
                  )}
                  {v === "replies" && newReply && (
                    <span className="absolute -top-0.5 -right-1 h-1.5 w-1.5 rounded-full bg-status-done" />
                  )}
                  {v === "activity" && status === "running" && (
                    <span className="absolute -top-0.5 -right-1 h-1.5 w-1.5 animate-pulse rounded-full bg-status-running" />
                  )}
                </span>
              </button>
            );
          })}
        </div>
        <span className="mr-0.5 ml-auto h-4 w-px shrink-0 bg-deck-border" />
        <EditorButton
          path={path}
          editors={editors}
          editor={editor}
          labeled={labels.has("editor")}
          onPick={onPickEditor}
        />
        <button
          type="button"
          aria-label={t("side.openWith", { app: keys("Finder") })}
          title={t("side.openWith", { app: keys("Finder") })}
          onClick={() => void openIn(path, "finder", keys("Finder"))}
          className={ICON_BUTTON}
        >
          <FolderOpen size={14} />
          {labels.has("finder") && keys("Finder")}
        </button>
        <button
          type="button"
          aria-label={t("app.hideSidebar")}
          title={`${t("app.hideSidebar")} (${keys("⌘B")})`}
          onClick={onCollapse}
          className={ICON_BUTTON}
        >
          <PanelRightClose size={14} />
        </button>
      </section>

      {view === "replies" && (
        <ReplyPanel
          path={path}
          signal={replySignal}
          working={activity.turnPrompt}
          light={light}
          reviewTargets={reviewTargets}
          reviewCurrent={reviewCurrent}
          reviewNewAgents={reviewNewAgents}
          onSendReview={onSendReview}
          reviewMarks={reviewMarks}
          tabLabels={tabLabels}
        />
      )}
      {view === "activity" && <ActivityPanel activity={activity} />}

      {view === "changes" && (
        <ChangesPanel
          path={path}
          changes={changes}
          refreshing={refreshing}
          light={light}
          onRefresh={() => void refreshGit()}
        />
      )}

      {view === "handoff" && (
        <section className="flex min-h-0 flex-1 flex-col">
          <header className="flex items-center gap-1.5 px-3 py-2 text-[11px] font-semibold tracking-wide text-deck-muted uppercase">
            <FileText size={12} />
            {doc?.name ?? "HANDOFF.md / CLAUDE.md"}
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4 select-text">
            {needsHandoffProtocol(doc, globalProtocol) && (
              <div className="mb-3 rounded-md border border-deck-border bg-deck-bg p-2.5 select-none">
                <p className="text-deck-muted">{t("side.handoffPitch")}</p>
                <button
                  type="button"
                  onClick={() => {
                    setAddError(null);
                    invoke("add_handoff_protocol", { path, lang })
                      .then(() => refreshDoc())
                      .catch((e) => setAddError(translateError(e)));
                  }}
                  title={t("side.handoffTitle")}
                  className="mt-2 flex items-center gap-1.5 rounded-md bg-deck-hover px-2.5 py-1 text-deck-text hover:bg-deck-border"
                >
                  <NotebookPen size={13} className="text-deck-accent" />
                  {t("side.handoffButton")}
                </button>
                {addError && <p className="mt-1.5 text-status-alert">{addError}</p>}
              </div>
            )}
            {doc ? (
              <MarkdownView content={doc.content} light={light} basePath={path} />
            ) : (
              <p className="text-deck-muted">{t("side.noDoc")}</p>
            )}
          </div>
        </section>
      )}
    </aside>
  );
}

/** 「用編輯器開啟」：只列出有裝的編輯器，記住上次選的；一個都沒裝時打開 VS Code 下載頁。 */
function EditorButton({
  path,
  editors,
  editor,
  labeled,
  onPick,
}: {
  path: string;
  editors: EditorInfo[] | null;
  editor: EditorInfo | null;
  /** 夠寬：圖示旁顯示編輯器名稱 */
  labeled: boolean;
  onPick: (id: string) => void;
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

  if (editors?.length === 0) {
    return (
      <button
        type="button"
        onClick={() => void openUrl(EDITOR_DOWNLOAD.url)}
        aria-label={t("side.notInstalled", { app: EDITOR_DOWNLOAD.label })}
        title={t("side.notInstalled", { app: EDITOR_DOWNLOAD.label })}
        className={`${ICON_BUTTON} opacity-50`}
      >
        <Download size={14} />
        {labeled && EDITOR_DOWNLOAD.label}
      </button>
    );
  }

  const label = editor?.label ?? t("side.editor");
  const choices = editors ?? [];
  return (
    <div ref={menuRef} className="relative flex shrink-0">
      <button
        type="button"
        disabled={!editor}
        onClick={() => editor && void openIn(path, editor.id, editor.label)}
        aria-label={t("side.openWith", { app: label })}
        title={t("side.openWith", { app: label })}
        className={`${ICON_BUTTON} ${choices.length > 1 ? "rounded-r-none pr-0.5" : ""}`}
      >
        <Code2 size={14} />
        {labeled && label}
      </button>
      {choices.length > 1 && (
        <button
          type="button"
          aria-label={t("side.pickEditor")}
          aria-expanded={open}
          title={t("side.pickEditor")}
          onClick={() => setOpen((o) => !o)}
          className={`${ICON_BUTTON} rounded-l-none px-0.5`}
        >
          <ChevronDown size={13} />
        </button>
      )}
      {open && (
        <div
          role="menu"
          className="absolute top-8 right-0 z-40 min-w-40 rounded-lg border border-deck-border bg-deck-panel p-1 shadow-xl"
        >
          {choices.map((e) => (
            <button
              key={e.id}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onPick(e.id);
                void openIn(path, e.id, e.label);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[12.5px] text-deck-text hover:bg-deck-hover"
            >
              <span className="w-3.5">
                {e.id === editor?.id && <Check size={13} className="text-deck-accent" />}
              </span>
              {e.label}
            </button>
          ))}
          <p className="px-2.5 pt-1.5 pb-1 text-[11px] text-deck-muted">{t("side.editorFooter")}</p>
        </div>
      )}
    </div>
  );
}
