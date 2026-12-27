import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_FONT_SIZE } from "./fontSize";
import {
  loadFontSize,
  loadSidebarPref,
  loadSidebarWidth,
  loadThemePref,
  saveFontSize,
  saveSidebarPref,
  saveSidebarWidth,
  saveThemePref,
} from "./preferences";

const platform = vi.hoisted(() => ({ isMac: true }));
vi.mock("./platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./platform")>()),
  get isMac() {
    return platform.isMac;
  },
}));

let store: Map<string, string>;

beforeEach(() => {
  platform.isMac = true;
  store = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("preferences", () => {
  it("沒存過時用預設值", () => {
    expect(loadFontSize()).toBe(DEFAULT_FONT_SIZE);
    expect(loadThemePref()).toBe("argus");
    expect(loadSidebarPref()).toBe(true);
    expect(loadSidebarWidth()).toBeNull();
  });

  it("存了讀得回來", () => {
    saveFontSize(16);
    saveThemePref("clear-dark");
    saveSidebarPref(false);
    saveSidebarWidth(333);
    expect(loadFontSize()).toBe(16);
    expect(loadThemePref()).toBe("clear-dark");
    expect(loadSidebarPref()).toBe(false);
    expect(loadSidebarWidth()).toBe(333);
  });

  it("沿用舊版的鍵名，升級後設定不會不見", () => {
    saveFontSize(16);
    saveThemePref("clear-dark");
    saveSidebarPref(true);
    saveSidebarWidth(333);
    expect(Object.fromEntries(store)).toEqual({
      "argus.fontSize": "16",
      "argus.theme": "clear-dark",
      "argus.sidebar": "open",
      "argus.sidebarWidth": "333",
    });
    saveSidebarWidth(null);
    expect(store.has("argus.sidebarWidth")).toBe(false);
  });

  it("「跟隨終端機」在 Windows 退回預設配色", () => {
    saveThemePref("terminal-app");
    expect(loadThemePref()).toBe("terminal-app");
    platform.isMac = false;
    expect(loadThemePref()).toBe("argus");
  });

  it("儲存空間不能用時不會壞掉", () => {
    const fail = () => {
      throw new Error("denied");
    };
    vi.stubGlobal("localStorage", { getItem: fail, setItem: fail, removeItem: fail });
    expect(() => saveFontSize(16)).not.toThrow();
    expect(() => saveSidebarWidth(null)).not.toThrow();
    expect(loadFontSize()).toBe(DEFAULT_FONT_SIZE);
    expect(loadThemePref()).toBe("argus");
    expect(loadSidebarPref()).toBe(true);
    expect(loadSidebarWidth()).toBeNull();
  });
});
