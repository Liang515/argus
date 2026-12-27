import { useCallback, useEffect, useState } from "react";
import {
  loadSidebarPref,
  loadSidebarWidth,
  saveSidebarPref,
  saveSidebarWidth,
} from "../lib/preferences";
import {
  clampSidebarWidth,
  resizeSidebar,
  type SidebarState,
  sidebarVisible,
  toggleSidebar,
} from "../lib/sidebar";

/** 側欄的開關與寬度：記住使用者的選擇，並跟著視窗寬度調整。規則在 lib/sidebar.ts。 */
export function useSidebar() {
  // 側欄：pref 是使用者選的（會記住），視窗太窄時自動藏起來
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  const [sidebar, setSidebar] = useState<SidebarState>(() =>
    resizeSidebar({ pref: loadSidebarPref(), narrow: false, peek: false }, window.innerWidth),
  );
  const [sidebarWidth, setSidebarWidth] = useState<number | null>(loadSidebarWidth);
  const sidebarOpen = sidebarVisible(sidebar);
  const width = clampSidebarWidth(sidebarWidth, windowWidth);
  const flip = useCallback(() => setSidebar(toggleSidebar), []);
  const resetWidth = useCallback(() => setSidebarWidth(null), []);

  useEffect(() => {
    saveSidebarPref(sidebar.pref);
  }, [sidebar.pref]);

  useEffect(() => {
    saveSidebarWidth(sidebarWidth);
  }, [sidebarWidth]);

  useEffect(() => {
    const onResize = () => {
      const width = window.innerWidth;
      setWindowWidth(width);
      setSidebar((s) => resizeSidebar(s, width));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  return {
    sidebar,
    sidebarOpen,
    windowWidth,
    width,
    setWidth: setSidebarWidth,
    resetWidth,
    flip,
  };
}
