/** shell 有特殊意義的 ASCII 字元，前面要加反斜線（和 macOS「終端機」貼上檔案時一樣）。 */
const SHELL_SPECIAL = /[\s!"#$&'()*,;<>?[\\\]^`{|}~]/g;

// biome-ignore lint/suspicious/noControlCharactersInRegex: 要找的就是控制字元
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * 把一個路徑轉成可以直接貼進 shell／agent 輸入框的形式。
 * 中文等非 ASCII 字元照原樣；有換行等控制字元時改用單引號包起來（反斜線＋換行會變成接續下一行）。
 */
export function quotePath(path: string): string {
  if (CONTROL.test(path)) return `'${path.replace(/'/g, `'\\''`)}'`;
  return path.replace(SHELL_SPECIAL, "\\$&");
}

/**
 * 從 Finder 複製或拖進來的檔案，轉成貼上的文字：路徑以空白分隔，最後多一個空白方便接著打字。
 * Claude Code 認得貼上的圖片路徑，會讀出真正的圖片，而不是剪貼簿裡的檔案圖示。
 */
export function pastedPaths(paths: string[]): string {
  if (paths.length === 0) return "";
  return `${paths.map(quotePath).join(" ")} `;
}
