import { FolderOpen } from "lucide-react";
import { keys, t } from "../lib/i18n";

/** 還沒有任何分頁時的畫面：開資料夾、先當一般終端機用，以及幾個常用快捷鍵。 */
export function EmptyStage({ onAdd, onHome }: { onAdd: () => void; onHome: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 text-deck-muted">
      <p className="text-sm">{t("app.emptyTitle")}</p>
      <button
        type="button"
        onClick={onAdd}
        className="flex items-center gap-2 rounded-lg border border-deck-border bg-deck-panel px-4 py-2 text-sm text-deck-text hover:bg-deck-hover"
      >
        <FolderOpen size={16} />
        {t("app.openFolder")}
        <kbd className="ml-1 text-xs text-deck-muted">{keys("⌘T")}</kbd>
      </button>
      {/* 新裝好還沒有專案時，也能先當一般終端機用（開在家目錄） */}
      <button
        type="button"
        onClick={onHome}
        className="-mt-1 text-xs text-deck-muted underline-offset-2 hover:text-deck-text hover:underline"
      >
        {t("app.justTerminal")}
      </button>
      <dl className="mt-2 grid grid-cols-[auto_auto] gap-x-4 gap-y-1 text-xs">
        {[
          [keys("⌘K"), t("app.emptySearch")],
          [keys("⌘J"), t("app.emptyRecap")],
          [keys("⌘B"), t("app.emptySidebar")],
          [keys("⌘/"), t("app.emptyAll")],
        ].map(([keys, desc]) => (
          <div key={keys} className="contents">
            <dt className="text-right font-mono text-deck-text">{keys}</dt>
            <dd>{desc}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
