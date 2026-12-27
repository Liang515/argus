import { type Platform, platform } from "./platform";

/** shell 有特殊意義的 ASCII 字元，前面要加反斜線（和 macOS「終端機」貼上檔案時一樣）。 */
const SHELL_SPECIAL = /[\s!"#$&'()*,;<>?[\\\]^`{|}~]/g;

// biome-ignore lint/suspicious/noControlCharactersInRegex: 要找的就是控制字元
const CONTROL = /[\u0000-\u001f\u007f]/;

/** PowerShell 裡不加引號也安全的路徑；其他（空白、括號、& 等）一律加引號。 */
const POWERSHELL_PLAIN = /^[\p{L}\p{N}\\/:._~-]+$/u;
/** 在 PowerShell 雙引號裡仍有作用的字元；彎雙引號也會被當成引號。 */
const POWERSHELL_EXPANDS = /[$`"“”„]/;

/**
 * PowerShell 的反斜線不是跳脫字元，要用引號包。平常用雙引號（和 Windows Terminal 拖放檔案一樣），
 * 檔名有 $ 之類會被展開的字元才改用單引號；PowerShell 把彎單引號也當引號，所以一起重複兩次。
 */
function quoteWindowsPath(path: string): string {
  if (POWERSHELL_PLAIN.test(path)) return path;
  if (POWERSHELL_EXPANDS.test(path)) return `'${path.replace(/['‘’‚‛]/g, "$&$&")}'`;
  return `"${path}"`;
}

/**
 * 把一個路徑轉成可以直接貼進 shell／agent 輸入框的形式。
 * 中文等非 ASCII 字元照原樣；有換行等控制字元時改用單引號包起來（反斜線＋換行會變成接續下一行）。
 */
export function quotePath(path: string, target: Platform = platform): string {
  if (target === "windows") return quoteWindowsPath(path);
  if (CONTROL.test(path)) return `'${path.replace(/'/g, `'\\''`)}'`;
  return path.replace(SHELL_SPECIAL, "\\$&");
}

/**
 * 從 Finder／檔案總管複製或拖進來的檔案，轉成貼上的文字：路徑以空白分隔，最後多一個空白方便接著打字。
 * Claude Code 認得貼上的圖片路徑，會讀出真正的圖片，而不是剪貼簿裡的檔案圖示。
 */
export function pastedPaths(paths: string[], target: Platform = platform): string {
  if (paths.length === 0) return "";
  return `${paths.map((path) => quotePath(path, target)).join(" ")} `;
}
