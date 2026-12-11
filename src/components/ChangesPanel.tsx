import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, ChevronRight, ExternalLink, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { diffStatsSummary, firstChangedLine, parseUnifiedDiff } from "../lib/diff";
import { t, translateError } from "../lib/i18n";
import { changeBadge, type GitChange, type GitFileDiff, openPath, splitPath } from "../lib/project";

const TONE_CLASS = {
  added: "text-[#9ece6a]",
  modified: "text-[#e5c07b]",
  deleted: "text-[#f07178]",
  renamed: "text-[#61afef]",
  conflict: "text-[#f07178] font-bold",
} as const;

/** 淺色背景用的較深色，亮黃、亮綠在白底上看不清楚。 */
const TONE_CLASS_LIGHT: Record<keyof typeof TONE_CLASS, string> = {
  added: "text-[#2e7d32]",
  modified: "text-[#9a6700]",
  deleted: "text-[#c62828]",
  renamed: "text-[#1565c0]",
  conflict: "text-[#c62828] font-bold",
};

const DIFF_LINE_DARK = {
  hunk: "bg-[#61afef]/10 text-[#61afef]",
  add: "bg-[#9ece6a]/12 text-[#9ece6a]",
  del: "bg-[#f07178]/12 text-[#f07178]",
  ctx: "text-deck-muted",
} as const;

const DIFF_LINE_LIGHT = {
  hunk: "bg-[#1565c0]/8 text-[#1565c0]",
  add: "bg-[#2e7d32]/10 text-[#2e7d32]",
  del: "bg-[#c62828]/10 text-[#c62828]",
  ctx: "text-deck-muted",
} as const;

type DiffEntry =
  | { state: "loading" }
  | { state: "loaded"; diff: GitFileDiff }
  | { state: "error"; message: string };

function fileSignature(c: GitChange): string {
  return `${c.code}:${c.added ?? ""}:${c.deleted ?? ""}`;
}

/** 側欄「變更」：列出 git 變更與增刪行數，點一下展開精簡 inline diff，並保留一鍵開編輯器。 */
export function ChangesPanel({
  path,
  changes,
  refreshing,
  light,
  onRefresh,
}: {
  path: string;
  changes: GitChange[] | null | undefined;
  refreshing: boolean;
  light: boolean;
  onRefresh: () => void;
}) {
  const tones = light ? TONE_CLASS_LIGHT : TONE_CLASS;
  const diffColors = light ? DIFF_LINE_LIGHT : DIFF_LINE_DARK;
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [entry, setEntry] = useState<DiffEntry | null>(null);
  const requestSeq = useRef(0);
  const prevPath = useRef(path);

  const loadDiff = useCallback(
    (change: GitChange) => {
      const seq = ++requestSeq.current;
      setEntry({ state: "loading" });
      void invoke<GitFileDiff>("git_diff_file", {
        path,
        file: change.path,
        untracked: change.code === "??",
      })
        .then((diff) => {
          if (requestSeq.current === seq) setEntry({ state: "loaded", diff });
        })
        .catch((err) => {
          if (requestSeq.current === seq) {
            setEntry({ state: "error", message: translateError(err) });
          }
        });
    },
    [path],
  );

  // 切換專案分頁時重置展開狀態
  useEffect(() => {
    if (prevPath.current !== path) {
      prevPath.current = path;
      requestSeq.current++;
      setOpenFile(null);
      setEntry(null);
    }
  }, [path]);

  // 正在展開的檔案在 git 輪詢後有變動時自動重抓 diff；檔案消失（已還原或提交）就收合
  const openChange = changes?.find((c) => c.path === openFile) ?? null;
  const openSig = openChange ? fileSignature(openChange) : null;
  const prevOpenSig = useRef<string | null>(null);
  useEffect(() => {
    if (!openFile) {
      prevOpenSig.current = null;
      return;
    }
    if (!openChange) {
      // 還在載入清單時先保留；確認清單裡已經沒有這個檔才收合
      if (changes !== undefined) {
        setOpenFile(null);
        setEntry(null);
        prevOpenSig.current = null;
      }
      return;
    }
    if (prevOpenSig.current !== null && prevOpenSig.current !== openSig) {
      loadDiff(openChange);
    }
    prevOpenSig.current = openSig;
  }, [openFile, openChange, openSig, changes, loadDiff]);

  const summary = useMemo(() => (changes ? diffStatsSummary(changes) : null), [changes]);
  const parsedLines = useMemo(
    () => (entry?.state === "loaded" ? parseUnifiedDiff(entry.diff.content) : []),
    [entry],
  );
  const firstLine = useMemo(() => firstChangedLine(parsedLines), [parsedLines]);

  const toggle = (change: GitChange) => {
    if (openFile === change.path) {
      requestSeq.current++;
      setOpenFile(null);
      setEntry(null);
      prevOpenSig.current = null;
      return;
    }
    setOpenFile(change.path);
    prevOpenSig.current = fileSignature(change);
    loadDiff(change);
  };

  const openInEditor = (change: GitChange, absPath?: string, line?: number) => {
    const target = absPath ?? `${path.replace(/[/\\]+$/, "")}/${change.path}`;
    void openPath(target, false, line).catch(() => {});
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center justify-between px-3 py-2 text-[11px] font-semibold tracking-wide text-deck-muted uppercase">
        <span className="flex items-center gap-1.5">
          <span>
            {t("side.gitChanges")}
            {changes ? ` · ${changes.length}` : ""}
          </span>
          {summary && (summary.added > 0 || summary.deleted > 0) && (
            <span className="font-mono font-normal normal-case">
              {summary.added > 0 && <span className={tones.added}>+{summary.added}</span>}
              {summary.added > 0 && summary.deleted > 0 && " "}
              {summary.deleted > 0 && <span className={tones.deleted}>-{summary.deleted}</span>}
            </span>
          )}
        </span>
        <button
          type="button"
          aria-label={t("side.refreshGit")}
          onClick={onRefresh}
          className="rounded p-1 hover:bg-deck-hover hover:text-deck-text"
        >
          <RefreshCw size={12} className={refreshing ? "animate-spin" : ""} />
        </button>
      </header>
      <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-1.5 pb-2">
        {changes === undefined && <li className="px-1.5 text-deck-muted">{t("side.loading")}</li>}
        {changes === null && <li className="px-1.5 text-deck-muted">{t("side.notRepo")}</li>}
        {changes?.length === 0 && <li className="px-1.5 text-deck-muted">{t("side.noChanges")}</li>}
        {changes?.map((c) => {
          const badge = changeBadge(c.code);
          const { dir, name } = splitPath(c.path);
          const expanded = openFile === c.path;
          const deleted = badge.tone === "deleted";
          const hasStats =
            (typeof c.added === "number" && c.added > 0) ||
            (typeof c.deleted === "number" && c.deleted > 0);
          return (
            <li
              key={`${c.code}${c.path}`}
              className={expanded ? "rounded-md border border-deck-border/60 bg-deck-bg/50" : ""}
            >
              <div className="group flex items-center rounded hover:bg-deck-hover">
                <button
                  type="button"
                  onClick={() => toggle(c)}
                  aria-expanded={expanded}
                  title={c.path}
                  className="flex min-w-0 flex-1 items-center gap-1.5 px-1.5 py-1 text-left"
                >
                  {expanded ? (
                    <ChevronDown size={12} className="shrink-0 text-deck-muted" />
                  ) : (
                    <ChevronRight size={12} className="shrink-0 text-deck-muted" />
                  )}
                  <span className={`w-3 shrink-0 text-center font-mono ${tones[badge.tone]}`}>
                    {badge.label}
                  </span>
                  <span className="min-w-0 flex-1 truncate">
                    <span className="text-deck-text">{name}</span>
                    {dir && <span className="ml-1.5 text-deck-muted">{dir}</span>}
                  </span>
                  {hasStats && (
                    <span className="shrink-0 font-mono text-[11px]">
                      {c.added ? <span className={tones.added}>+{c.added}</span> : null}
                      {c.added && c.deleted ? " " : null}
                      {c.deleted ? <span className={tones.deleted}>-{c.deleted}</span> : null}
                    </span>
                  )}
                </button>
                {!deleted && (
                  <button
                    type="button"
                    aria-label={t("act.openFile")}
                    title={t("act.openFile")}
                    onClick={() =>
                      openInEditor(
                        c,
                        expanded && entry?.state === "loaded" ? entry.diff.abs_path : undefined,
                        expanded ? firstLine : undefined,
                      )
                    }
                    className={`mr-1 shrink-0 rounded p-1 text-deck-muted hover:bg-deck-border/60 hover:text-deck-text ${
                      expanded
                        ? "opacity-100"
                        : "opacity-0 group-hover:opacity-100 focus:opacity-100"
                    }`}
                  >
                    <ExternalLink size={12} />
                  </button>
                )}
              </div>

              {expanded && entry && (
                <div className="border-t border-deck-border/60 select-text">
                  {entry.state === "loading" && (
                    <p className="px-2.5 py-2 text-[11.5px] text-deck-muted">
                      {t("side.diffLoading")}
                    </p>
                  )}
                  {entry.state === "error" && (
                    <p className="px-2.5 py-2 text-[11.5px] text-status-alert">
                      {t("side.diffFailed", { err: entry.message })}
                    </p>
                  )}
                  {entry.state === "loaded" && entry.diff.binary && (
                    <p className="px-2.5 py-2 text-[11.5px] text-deck-muted">
                      {t("side.diffBinary")}
                    </p>
                  )}
                  {entry.state === "loaded" && !entry.diff.binary && parsedLines.length === 0 && (
                    <p className="px-2.5 py-2 text-[11.5px] text-deck-muted">
                      {t("side.diffEmpty")}
                    </p>
                  )}
                  {entry.state === "loaded" && !entry.diff.binary && parsedLines.length > 0 && (
                    <div className="max-h-72 overflow-auto py-1 font-mono text-[11px] leading-4">
                      {parsedLines.map((line, i) => (
                        <div
                          // biome-ignore lint/suspicious/noArrayIndexKey: diff 內容唯讀且整體替換
                          key={i}
                          className={`whitespace-pre px-2 ${diffColors[line.kind]}`}
                        >
                          {line.text}
                        </div>
                      ))}
                    </div>
                  )}
                  {entry.state === "loaded" && entry.diff.truncated && (
                    <div className="flex items-center justify-between gap-2 border-t border-deck-border/60 px-2.5 py-1 text-[11px] text-deck-muted select-none">
                      <span>{t("side.diffTruncated")}</span>
                      {entry.diff.abs_path && (
                        <button
                          type="button"
                          onClick={() => openInEditor(c, entry.diff.abs_path, firstLine)}
                          className="shrink-0 text-deck-accent hover:underline"
                        >
                          {t("side.diffOpenEditor")}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
