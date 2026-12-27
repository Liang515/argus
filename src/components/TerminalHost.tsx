import { useEffect, useRef } from "react";
import type { TerminalSession } from "../lib/terminalSession";

export function TerminalHost({ session, active }: { session: TerminalSession; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) session.attach(ref.current);
  }, [session]);
  // 背景分頁用 visibility 隱藏而非 unmount：保留 scrollback，尺寸也跟著視窗調整。
  // 留白放在外層，xterm 本身維持滿版，fit 與 WebGL 畫面才會對齊。
  return (
    <div
      className={`absolute inset-0 bg-deck-bg pt-2 pl-3 ${active ? "" : "pointer-events-none invisible"}`}
    >
      <div ref={ref} className="h-full w-full" />
    </div>
  );
}
