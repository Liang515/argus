import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import Markdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { markdownLinkTarget } from "../lib/filePaths";
import { t } from "../lib/i18n";
import { openPath } from "../lib/project";

/** react-markdown 預設會清掉 file://、App.tsx:42、C:\… 等本機路徑，這裡改用白名單放行合法路徑。 */
function transformMarkdownUrl(url: string, key: string): string {
  if (key === "href") return markdownLinkTarget(url) ? url : "";
  return defaultUrlTransform(url);
}

/** 打開 Markdown 裡的連結：網址交給瀏覽器，本機路徑先經後端確認存在再開啟（⌥／Alt＋點擊改在 Finder 顯示）。 */
async function openMarkdownHref(href: string, basePath: string, reveal: boolean) {
  const target = markdownLinkTarget(href);
  if (!target) return;
  if (target.kind === "url") {
    await openUrl(target.url).catch(() => {});
    return;
  }
  const resolved = await invoke<({ path: string; isDir: boolean } | null)[]>("resolve_paths", {
    base: basePath,
    candidates: [target.path],
  }).catch(() => []);
  const hit = resolved[0];
  if (!hit) return;
  await openPath(hit.path, reveal, target.line, target.column).catch(() => {});
}

/** 側欄用的 Markdown 排版（交接文件、agent 回覆）。 */
export function MarkdownView({
  content,
  light,
  basePath,
}: {
  content: string;
  light: boolean;
  /** 解析相對路徑連結的專案資料夾 */
  basePath: string;
}) {
  return (
    <article
      className={`prose prose-sm ${light ? "" : "prose-invert"} min-w-0 max-w-none break-words prose-headings:mb-2 prose-headings:mt-4 prose-p:my-1.5 prose-pre:bg-deck-bg prose-code:before:content-none prose-code:after:content-none`}
    >
      <Markdown
        remarkPlugins={[remarkGfm]}
        urlTransform={transformMarkdownUrl}
        components={{
          a: ({ href, children }) => {
            const target = href ? markdownLinkTarget(href) : null;
            if (!target) return <span>{children}</span>;
            const title =
              target.kind === "path"
                ? `${target.path}${target.line ? `:${target.line}` : ""}`
                : target.url;
            return (
              <a
                href={href}
                title={title}
                onClick={(e) => {
                  e.preventDefault();
                  if (href) void openMarkdownHref(href, basePath, e.altKey);
                }}
              >
                {children}
              </a>
            );
          },
          // 窄側欄裡的寬表格自己橫向捲動，不把整份清單撐開
          table: ({ children }) => (
            <div className="my-2 overflow-x-auto">
              <table>{children}</table>
            </div>
          ),
          // 本機相對路徑的圖片在 webview 讀不到，只顯示替代文字
          img: ({ alt }) => (
            <span className="text-deck-muted">{t("side.image", { alt: String(alt ?? "") })}</span>
          ),
        }}
      >
        {content}
      </Markdown>
    </article>
  );
}
