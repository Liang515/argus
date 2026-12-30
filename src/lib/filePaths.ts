import { type Platform, platform } from "./platform";

/** 終端機一行文字裡看起來像檔案路徑的片段（還沒確認存在）。 */
export interface PathCandidate {
  /** 在這行文字裡的起訖位置（end 不含） */
  start: number;
  end: number;
  /** 去掉 `:行號:欄` 之後的路徑，用來確認檔案是否存在 */
  path: string;
  /** `src/a.ts:12:3` 的 12 與 3，用編輯器打開時跳到這裡 */
  line?: number;
  column?: number;
}

// 空白、引號、括號與中文標點都當成分隔
const SEPARATOR = /[\s"'`()[\]{}<>|,;，。、：；！？（）「」『』【】]/;
// 片段結尾常黏著句點、冒號等標點
const TRAILING = /[.:!?…]+$/;
const LINE_SUFFIX = /:(\d+)(?::(\d+))?$/;
const HAS_EXTENSION = /\.[A-Za-z][A-Za-z0-9]{0,9}$/;

function looksLikePath(token: string, target: Platform): boolean {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(token)) return false; // 網址交給 WebLinksAddon
  // 網路路徑（\\server\share、//server/share）：光是查詢存不存在，Windows 就會連到那台主機
  if (/^[\\/]{2}/.test(token)) return false;
  if (token === "~" || token.startsWith("~/")) return true;
  if (/^\.{1,2}\//.test(token)) return true;
  if (target === "windows") {
    // C:\a\b、C:/a/b、~\a、.\a，或 src\a.ts 這種反斜線分隔的相對路徑
    if (/^[A-Za-z]:[\\/]/.test(token) || /^(~|\.{1,2})\\/.test(token)) return true;
    if (token.includes("\\")) return /[A-Za-z0-9一-鿿]/.test(token);
  }
  if (token.includes("/")) return /[A-Za-z0-9一-鿿]/.test(token);
  return HAS_EXTENSION.test(token) && /^[\w@+\-.一-鿿]+$/.test(token);
}

/** 一段文字（已去掉結尾標點）變成候選路徑；`:行號:欄` 拆出來。 */
function candidate(start: number, raw: string): PathCandidate {
  const suffix = LINE_SUFFIX.exec(raw);
  return {
    start,
    end: start + raw.length,
    path: suffix ? raw.slice(0, suffix.index) : raw,
    line: suffix ? Number(suffix[1]) : undefined,
    column: suffix?.[2] ? Number(suffix[2]) : undefined,
  };
}

// 檔名裡常見、但一般當成分隔的字元：空白與括號（`會議記錄（富邦版）.pdf`、`a (1).png`）
const IN_NAME = /[ ()（）「」『』【】[\]]/;
// 往後接的上限：最多跨幾段、最長幾個字
const MAX_SPAN_PARTS = 8;
const MAX_SPAN_CHARS = 200;
// 路徑開頭：`~/`、`./`、`../`、`/`、`C:\`（反斜線版本也算）
const PATH_START = /^(~|\.{1,2}|[A-Za-z]:)?[\\/]/;

/**
 * 從看起來像路徑開頭的片段（`~/…`、`/…`、`C:\…`）往後接上空白與括號後面的部分，
 * 結尾有副檔名的都列為候選，例如 `~/a/261125 會議記錄（富邦版）.pdf`。
 * 存不存在交給後端判斷，重疊時留最長的存在路徑（見 [`pickExisting`]）。
 */
function spanningCandidates(text: string, start: number, first: string): PathCandidate[] {
  // 已經帶行號（`a.ts:12:3`）表示路徑到這裡結束
  if (!PATH_START.test(first) || LINE_SUFFIX.test(first)) return [];
  const out: PathCandidate[] = [];
  let i = start + first.length;
  for (let parts = 0; parts < MAX_SPAN_PARTS && i - start < MAX_SPAN_CHARS; parts++) {
    // 跳過前一段結尾被去掉的標點，停在分隔字元上；只跨過檔名裡會出現的那幾種
    while (i < text.length && !SEPARATOR.test(text[i])) i++;
    if (i >= text.length || !IN_NAME.test(text[i])) break;
    while (i < text.length && IN_NAME.test(text[i])) i++;
    let j = i;
    while (j < text.length && !SEPARATOR.test(text[j])) j++;
    // 下一段自己就是另一個路徑的開頭（`a.sh 與 ../b.rs`）：不是同一個檔名
    if (PATH_START.test(text.slice(i, j))) break;
    const raw = text.slice(start, j).replace(TRAILING, "");
    if (j > i && HAS_EXTENSION.test(raw.replace(LINE_SUFFIX, ""))) {
      out.push(candidate(start, raw));
    }
    i = j;
  }
  return out;
}

/** 找出一行裡的候選路徑，例如 `src/App.tsx:313`、`~/Desktop/x`、`README.md`。 */
export function findPathCandidates(text: string, target: Platform = platform): PathCandidate[] {
  const found: PathCandidate[] = [];
  let i = 0;
  while (i < text.length) {
    while (i < text.length && SEPARATOR.test(text[i])) i++;
    const start = i;
    while (i < text.length && !SEPARATOR.test(text[i])) i++;
    const raw = text.slice(start, i).replace(TRAILING, "");
    const c = candidate(start, raw);
    if (c.path && looksLikePath(c.path, target)) {
      found.push(c);
      found.push(...spanningCandidates(text, start, raw));
    }
  }
  return found;
}

/**
 * 候選路徑查過存在與否之後，挑出要變成連結的：重疊的只留最長的那個
 * （`~/a/b 會議記錄.pdf` 存在時，不要再把 `~/a/b` 標成另一個連結）。回傳 `found` 的索引。
 */
export function pickExisting(found: PathCandidate[], exists: boolean[]): number[] {
  const order = found
    .map((_, i) => i)
    .filter((i) => exists[i])
    .sort((a, b) => found[b].end - found[b].start - (found[a].end - found[a].start));
  const kept: number[] = [];
  for (const i of order) {
    const c = found[i];
    if (kept.every((k) => found[k].end <= c.start || c.end <= found[k].start)) kept.push(i);
  }
  return kept.sort((a, b) => found[a].start - found[b].start);
}

/** xterm 一格的必要資訊（寬字元佔兩格，第二格寬度是 0）。 */
export interface CellLike {
  getChars(): string;
  getWidth(): number;
}

/**
 * 把一行格子轉成文字，並記下每個字元落在第幾格（0 起算）與佔幾格。
 * 前面有中文等寬字元時，字串位置和格子位置不同，畫底線要用格子位置。
 */
export function lineText(cells: CellLike[]): { text: string; col: number[]; width: number[] } {
  let text = "";
  const col: number[] = [];
  const width: number[] = [];
  cells.forEach((cell, x) => {
    const w = cell.getWidth();
    if (w === 0) return;
    const chars = cell.getChars() || " ";
    for (let k = 0; k < chars.length; k++) {
      col.push(x);
      width.push(w);
    }
    text += chars;
  });
  return { text, col, width };
}

/**
 * 一般文字裡的網址（給 WebLinksAddon）：沿用它預設的規則，再讓全形標點（「。，」（）等，
 * U+3000–303F、U+FF00–FFEF）結束網址。中文回覆常把句號直接接在網址後面，
 * 預設規則會把「。」算進去，變成不合法網址而整個點不了。
 */
export const URL_REGEX =
  /(https?|HTTPS?):[/]{2}[^\s"'!*(){}|\\^<>`\u3000-\u303f\uff00-\uffef]*[^\s"':,.!?{}|\\^~[\]`()<>\u3000-\u303f\uff00-\uffef]/;

/** 沒寫 `https://` 的網址在一行文字裡的起訖位置（end 不含）與要打開的完整網址。 */
export interface BareUrl {
  start: number;
  end: number;
  url: string;
}

// 只認常見的網域結尾；和副檔名撞名的（.md、.sh、.rs、.py 等）不列，免得檔名變成網址
const BARE_URL =
  /((?:[a-z0-9-]+\.)+(?:com|org|net|edu|gov|io|dev|app|ai|co|me|tw|jp|hk|uk))(?::\d{2,5})?(?:[/?#][^\s"'!*(){}|\\^<>`\u3000-\u303f\uff00-\uffef]*)?/gi;
const BARE_URL_TRAILING = /[:,.!?~[\]]+$/;

/**
 * `.app` 結尾的是 macOS App（`Argus.app`、`argus.app/Contents`）、程式碼（`this.app`）或
 * 識別碼（`com.example.app`），不是網域。兩段的（`linear.app/features`）要全小寫又帶路徑才當網址。
 */
function looksLikeAppName(host: string, rest: string): boolean {
  const labels = host.split(".");
  if (labels.length === 2) {
    return host !== host.toLowerCase() || !/^(?::\d+)?\/(?!Contents(?:\/|$))./.test(rest);
  }
  if (rest) return false;
  return /^(com|org|net|io)$/i.test(labels[0]) || (labels.length === 3 && labels[0] === "dev");
}

/**
 * 找出沒寫 `https://` 的網址，例如 `jot-list.com/about`。email、完整網址的一部分、
 * macOS 的 `Argus.app` 與 `com.example.app` 這種識別碼不算。
 */
export function findBareUrls(text: string): BareUrl[] {
  const full = [...text.matchAll(new RegExp(URL_REGEX, "g"))].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
  }));
  const out: BareUrl[] = [];
  for (const m of text.matchAll(BARE_URL)) {
    const start = m.index;
    const raw = m[0].replace(BARE_URL_TRAILING, "");
    const end = start + raw.length;
    // 前後還黏著別的字：email、路徑或網址的中段、`example.com.md` 這種檔名
    if (start > 0 && /[\w@./\\:~%+=&?#$-]/.test(text[start - 1])) continue;
    if (/^(?:[\w@\\-]|\.\w)/.test(text.slice(end))) continue;
    if (full.some((u) => start < u.end && u.start < end)) continue;
    const labels = m[1].split(".");
    if (labels.some((l) => l.startsWith("-") || l.endsWith("-"))) continue;
    const tld = labels[labels.length - 1];
    if (tld !== tld.toLowerCase()) continue; // System.IO 之類的程式碼
    if (tld === "app" && looksLikeAppName(m[1], raw.slice(m[1].length))) continue;
    out.push({ start, end, url: `https://${raw}` });
  }
  return out;
}

/**
 * 網址是不是被終端機折成兩行：這一行只看得到半截，打開會是錯的頁面。
 * `padded`：下一個寬字元塞不下最後一格，行尾補了一格空白。
 */
export function isCutByWrap(
  text: string,
  { start, end }: BareUrl,
  wrap: { fromPrevious: boolean; toNext: boolean; padded: boolean },
): boolean {
  if (wrap.fromPrevious && start === 0) return true;
  if (!wrap.toNext) return false;
  // 補白代表下一行是中文等寬字元，只會接在路徑後面，不會接在網域後面
  if (wrap.padded && !/[/?#]/.test(text.slice(start, end))) return false;
  const rest = wrap.padded ? text.slice(end, -1) : text.slice(end);
  // 結尾標點不算在網址裡，但折到下一行時可能是網址的中段（`index.` + `html`）
  return rest.replace(BARE_URL_TRAILING, "") === "";
}

/**
 * OSC 8 開頭（`params;uri`）標的網址是不是把後面的中文也吃進去了。Claude Code 會把回覆裡的網址
 * 標成 OSC 8 連結，但它判斷網址時一路吃到空白，例如 `…/sign-in，按「使用` 整段都變成連結，
 * 底線過長、點了也打開錯的網址。這種連結就不建立，改由 URL_REGEX（在全形標點結束）找出正確的網址。
 */
export function isProseUrlHyperlink(data: string): boolean {
  const uri = data.slice(data.indexOf(";") + 1);
  if (!/^https?:\/\//i.test(uri)) return false;
  return URL_REGEX.exec(uri)?.[0] !== uri;
}

const HASH_LINE = /^#L([1-9]\d*)(?:(?:C|:)([1-9]\d*))?(?:-L?\d+(?:(?:C|:)\d+)?)?$/i;
const POSITIVE_LINE_SUFFIX = /:([1-9]\d*)(?::([1-9]\d*))?$/;
const KNOWN_EXTENSIONLESS = new Set([
  "Makefile",
  "Dockerfile",
  "LICENSE",
  "README",
  "Gemfile",
  "Procfile",
]);

export type LinkTarget =
  | { kind: "url"; url: string }
  | { kind: "path"; path: string; line?: number; column?: number };

function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) < 0x20 || s.charCodeAt(i) === 0x7f) return true;
  }
  return false;
}

function splitLineSuffix(
  raw: string,
  allowBare: boolean,
  os: Platform,
): { path: string; line?: number; column?: number } {
  const match = POSITIVE_LINE_SUFFIX.exec(raw);
  if (!match) return { path: raw };
  const base = raw.slice(0, match.index);
  if (!base) return { path: raw };
  const looksFileLike =
    allowBare ||
    base.includes("/") ||
    base.includes(".") ||
    base.startsWith("~") ||
    (os === "windows" && base.includes("\\")) ||
    KNOWN_EXTENSIONLESS.has(base);
  if (!looksFileLike) return { path: raw };
  return {
    path: base,
    line: Number(match[1]),
    ...(match[2] ? { column: Number(match[2]) } : {}),
  };
}

function homePath(rest: string, os: Platform): string | null {
  if (!rest || rest === "/") return "~";
  if (!rest.startsWith("/") || rest.startsWith("//") || rest.startsWith("/\\")) return null;
  const full = `~${rest}`;
  return os === "windows" ? full.replace(/\//g, "\\") : full;
}

/**
 * 終端機程式用 OSC 8 標的超連結要打開什麼：http(s) 網址，或 `file://` 指向的本機路徑
 * （包含 `file://~/…`、`file:///~/…`、直接寫 `~/…`，以及 `#L10-L20` 行號）。
 * 其他協定（以及別台主機的 file://）一律不開。
 */
export function hyperlinkTarget(uri: string, os: Platform = platform): LinkTarget | null {
  // 部分終端機程式（例如 agy 輸出 `~/…` 連結時）可能直接把家目錄路徑放進 OSC 8
  if (uri === "~" || uri.startsWith("~/")) {
    const path = homePath(uri.slice(1), os);
    return path ? { kind: "path", path } : null;
  }
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.protocol === "http:" || url.protocol === "https:") return { kind: "url", url: uri };
  if (url.protocol !== "file:") return null;
  const isHomeHost = url.hostname === "~";
  if (url.hostname && url.hostname !== "localhost" && !isHomeHost) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  let path: string | null;
  if (isHomeHost) {
    path = homePath(decoded, os);
  } else if (decoded === "/~" || decoded.startsWith("/~/")) {
    path = homePath(decoded.slice(2), os);
  } else if (os === "windows") {
    // Windows：file:///C:/a/b → C:\a\b
    path = /^\/[A-Za-z]:\//.test(decoded) ? decoded.slice(1).replace(/\//g, "\\") : null;
  } else {
    path = decoded || null;
  }
  if (!path) return null;
  const hash = HASH_LINE.exec(url.hash);
  if (!hash) return { kind: "path", path };
  return {
    kind: "path",
    path,
    line: Number(hash[1]),
    ...(hash[2] ? { column: Number(hash[2]) } : {}),
  };
}

/**
 * 側欄 Markdown（回覆、交接文件）裡的連結要打開什麼：
 * - `http://` / `https://` 網址
 * - `file://` 本機連結（含 `#L10-L20` 或 `:10:2`）
 * - 相對／絕對／家目錄檔案路徑（含 `App.tsx:42`、`src/a.ts#L10`、Windows `C:\a\b.ts:12`）
 * 頁內錨點（`#…`）、網路路徑（`//…`、`\\…`）與其他協定（`javascript:`、`sidecar://` 等）一律拒絕。
 */
export function markdownLinkTarget(href: string, os: Platform = platform): LinkTarget | null {
  const raw = href.trim();
  if (!raw || raw.startsWith("#") || hasControlChar(raw)) return null;
  if (/^https?:\/\//i.test(raw)) return hyperlinkTarget(raw, os);
  if (/^file:\/\//i.test(raw)) {
    const target = hyperlinkTarget(raw, os);
    if (target?.kind !== "path" || target.line !== undefined) return target;
    const split = splitLineSuffix(target.path, true, os);
    return split.line !== undefined
      ? {
          kind: "path",
          path: split.path,
          line: split.line,
          ...(split.column !== undefined ? { column: split.column } : {}),
        }
      : target;
  }
  if (/^[\\/]{2}/.test(raw)) return null;

  const hashIndex = raw.indexOf("#");
  const beforeHash = hashIndex === -1 ? raw : raw.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : raw.slice(hashIndex);
  if (!beforeHash) return null;

  const hashMatch = hash ? HASH_LINE.exec(hash) : null;
  let line = hashMatch ? Number(hashMatch[1]) : undefined;
  let column = hashMatch?.[2] ? Number(hashMatch[2]) : undefined;

  const isWinDrive = os === "windows" && /^[A-Za-z]:[\\/]/.test(beforeHash);
  let pathPart = beforeHash;
  if (line === undefined) {
    const split = splitLineSuffix(pathPart, isWinDrive, os);
    pathPart = split.path;
    line = split.line;
    column = split.column;
  }

  // 不是 Windows 磁碟代號時，路徑開頭若有冒號代表不明協定（javascript:、data:、file:a 等），一律拒絕
  if (!isWinDrive) {
    const colon = pathPart.indexOf(":");
    if (colon !== -1) {
      const sep = os === "windows" ? pathPart.search(/[\\/]/) : pathPart.indexOf("/");
      if (sep === -1 || colon < sep) return null;
    }
  }

  let decoded = pathPart;
  if (pathPart.includes("%")) {
    try {
      decoded = decodeURIComponent(pathPart);
    } catch {
      decoded = pathPart;
    }
  }
  if (!decoded || hasControlChar(decoded) || /^[\\/]{2}/.test(decoded)) return null;

  if (
    decoded === "~" ||
    decoded.startsWith("~/") ||
    (os === "windows" && decoded.startsWith("~\\"))
  ) {
    const rest = decoded.slice(1);
    const normalized = os === "windows" ? rest.replace(/\\/g, "/") : rest;
    const expanded = homePath(normalized, os);
    if (!expanded) return null;
    decoded = expanded;
  }

  return {
    kind: "path",
    path: decoded,
    ...(line !== undefined ? { line } : {}),
    ...(column !== undefined ? { column } : {}),
  };
}
