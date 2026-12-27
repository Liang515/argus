import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Check,
  ChevronDown,
  Code2,
  Download,
  FileText,
  FolderOpen,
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
import type { Reply } from "../lib/replies";
import type { ReviewDestination, ReviewMarks, ReviewTarget } from "../lib/review";
import { clampSidebarWidth } from "../lib/sidebar";
import type { ClaudeStatus } from "../lib/status";
import type { Tab } from "../lib/tabs";
import { ActivityPanel } from "./ActivityPanel";
import { ChangesPanel } from "./ChangesPanel";
import { MarkdownView } from "./MarkdownView";
import { ReplyPanel } from "./ReplyPanel";

const GIT_POLL_MS = 5000;
const DEBOUNCE_MS = 300;

type View = "replies" | "activity" | "changes" | "handoff";

const VIEWS: { id: View; label: MessageKey }[] = [
  { id: "replies", label: "side.tabReplies" },
  { id: "activity", label: "side.tabActivity" },
  { id: "changes", label: "side.tabChanges" },
  { id: "handoff", label: "side.tabHandoff" },
];

interface Props {
  tab: Tab;
  status: ClaudeStatus;
  activity: ActivityState;
  /** 這個專案有新回覆時會變（讓「回覆」重新讀檔） */
  replySignal: number;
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
  const [view, setView] = useState<View>("replies");
  const [dragging, setDragging] = useState(false);
  const dragCleanup = useRef<(() => void) | null>(null);
  const { id, path } = tab;
  // undefined：載入中；null：不是 git repo
  const [changes, setChanges] = useState<GitChange[] | null | undefined>(undefined);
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
      <section className="flex gap-1 border-b border-deck-border p-2">
        <EditorButton path={path} editors={editors} editor={editor} onPick={onPickEditor} />
        <button
          type="button"
          onClick={() => void openIn(path, "finder", keys("Finder"))}
          title={t("side.openWith", { app: keys("Finder") })}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-deck-muted hover:bg-deck-hover hover:text-deck-text"
        >
          <FolderOpen size={14} />
          {keys("Finder")}
        </button>
        <button
          type="button"
          aria-label={t("app.hideSidebar")}
          title={`${t("app.hideSidebar")} (${keys("⌘B")})`}
          onClick={onCollapse}
          className="flex shrink-0 items-center justify-center rounded-md px-1.5 text-deck-muted hover:bg-deck-hover hover:text-deck-text"
        >
          <PanelRightClose size={14} />
        </button>
      </section>

      <div className="mx-2.5 mt-2 mb-1 flex rounded-md bg-deck-bg p-0.5 text-[11.5px]">
        {VIEWS.map(({ id: v, label }) => (
          <button
            key={v}
            type="button"
            onClick={() => setView(v)}
            className={`flex min-w-0 flex-auto items-center justify-center gap-1 whitespace-nowrap rounded px-1 py-1 ${
              view === v
                ? "bg-deck-hover text-deck-text shadow-[inset_0_0_0_1px_var(--color-deck-border)]"
                : "text-deck-muted hover:text-deck-text"
            }`}
          >
            {t(label)}
            {v === "changes" && changes ? ` · ${changes.length}` : ""}
            {v === "activity" && status === "running" && (
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-status-running" />
            )}
          </button>
        ))}
      </div>

      {view === "replies" && (
        <ReplyPanel
          path={path}
          signal={replySignal}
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
  onPick,
}: {
  path: string;
  editors: EditorInfo[] | null;
  editor: EditorInfo | null;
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

  const button =
    "flex items-center justify-center gap-1.5 rounded-md py-1.5 text-deck-muted hover:bg-deck-hover hover:text-deck-text";

  if (editors?.length === 0) {
    return (
      <button
        type="button"
        onClick={() => void openUrl(EDITOR_DOWNLOAD.url)}
        title={t("side.notInstalled", { app: EDITOR_DOWNLOAD.label })}
        className={`${button} flex-1 text-deck-muted/50`}
      >
        <Download size={14} />
        {EDITOR_DOWNLOAD.label}
      </button>
    );
  }

  const label = editor?.label ?? t("side.editor");
  const choices = editors ?? [];
  return (
    <div ref={menuRef} className="relative flex flex-1">
      <button
        type="button"
        disabled={!editor}
        onClick={() => editor && void openIn(path, editor.id, editor.label)}
        title={t("side.openWith", { app: label })}
        className={`${button} min-w-0 flex-1 ${choices.length > 1 ? "rounded-r-none" : ""}`}
      >
        <Code2 size={14} className="shrink-0" />
        <span className="truncate">{label}</span>
      </button>
      {choices.length > 1 && (
        <button
          type="button"
          aria-label={t("side.pickEditor")}
          aria-expanded={open}
          title={t("side.pickEditor")}
          onClick={() => setOpen((o) => !o)}
          className={`${button} rounded-l-none px-1`}
        >
          <ChevronDown size={13} />
        </button>
      )}
      {open && (
        <div
          role="menu"
          className="absolute top-8 left-0 z-40 min-w-40 rounded-lg border border-deck-border bg-deck-panel p-1 shadow-xl"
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
