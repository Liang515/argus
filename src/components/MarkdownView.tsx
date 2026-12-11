import { openUrl } from "@tauri-apps/plugin-opener";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { t } from "../lib/i18n";

/** 側欄用的 Markdown 排版（交接文件、agent 回覆）。 */
export function MarkdownView({ content, light }: { content: string; light: boolean }) {
  return (
    <article
      className={`prose prose-sm ${light ? "" : "prose-invert"} min-w-0 max-w-none break-words prose-headings:mb-2 prose-headings:mt-4 prose-p:my-1.5 prose-pre:bg-deck-bg prose-code:before:content-none prose-code:after:content-none`}
    >
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => (
            <a
              href={href}
              onClick={(e) => {
                e.preventDefault();
                if (href && /^https?:/.test(href)) void openUrl(href);
              }}
            >
              {children}
            </a>
          ),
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
