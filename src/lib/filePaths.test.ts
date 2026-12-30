import { describe, expect, it, vi } from "vitest";
import {
  findBareUrls,
  findPathCandidates,
  hyperlinkTarget,
  isCutByWrap,
  isProseUrlHyperlink,
  lineText,
  markdownLinkTarget,
  pickExisting,
  URL_REGEX,
} from "./filePaths";

// 沒指定平台的測試用 macOS 規則；CI 也在 Windows 上跑，不能依跑測試的機器而定
vi.mock("./platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./platform")>()),
  platform: "mac",
  isMac: true,
}));

const paths = (text: string) => findPathCandidates(text).map((c) => c.path);

describe("findPathCandidates", () => {
  it("找出相對、家目錄、絕對路徑與帶行號的路徑", () => {
    expect(paths("改在 src/App.tsx:313 和 `~/Desktop/argus-signing`")).toEqual([
      "src/App.tsx",
      "~/Desktop/argus-signing",
    ]);
    expect(paths("看 /Users/me/專案/argus/README.md。")).toEqual([
      "/Users/me/專案/argus/README.md",
    ]);
    expect(paths("./run.sh 與 ../lib/a.rs:10:2")).toEqual(["./run.sh", "../lib/a.rs"]);
  });
  it("沒有斜線時要有副檔名才算", () => {
    expect(paths("更新 HANDOFF.md，再跑 npm test")).toEqual(["HANDOFF.md"]);
  });
  it("網址、純數字與一般文字不算", () => {
    expect(paths("見 https://example.com/a.html 共 3.5 秒 and/or")).toEqual(["and/or"]);
  });
  it("記下行號與欄號", () => {
    const [a, b, c] = findPathCandidates("src/a.ts:12:3 lib/b.rs:7 c.md");
    expect([a.line, a.column]).toEqual([12, 3]);
    expect([b.line, b.column]).toEqual([7, undefined]);
    expect([c.line, c.column]).toEqual([undefined, undefined]);
  });
  it("起訖位置包含行號、不含結尾標點", () => {
    const [c] = findPathCandidates("x src/a.ts:12.");
    expect([c.start, c.end]).toEqual([2, 13]);
  });
});

describe("lineText", () => {
  const cell = (chars: string, width: number) => ({ getChars: () => chars, getWidth: () => width });
  it("寬字元佔兩格，後面字元的格子位置要往後推", () => {
    const { text, col, width } = lineText([cell("中", 2), cell("", 0), cell("a", 1), cell("", 1)]);
    expect(text).toBe("中a ");
    expect(col).toEqual([0, 2, 3]);
    expect(width).toEqual([2, 1, 1]);
  });
});

describe("Windows 路徑", () => {
  it("認得磁碟代號與反斜線路徑，並拆出行號", () => {
    const found = findPathCandidates("error at C:\\proj\\src\\a.ts:12:3 and src\\b.ts", "windows");
    expect(found.map((c) => [c.path, c.line, c.column])).toEqual([
      ["C:\\proj\\src\\a.ts", 12, 3],
      ["src\\b.ts", undefined, undefined],
    ]);
  });
});

describe("不當成路徑的", () => {
  it("網路路徑（滑過就會連線）兩個平台都略過", () => {
    for (const target of ["mac", "windows"] as const) {
      expect(findPathCandidates("see \\\\attacker\\share\\a.txt", target)).toEqual([]);
      expect(findPathCandidates("see //attacker/share/a.txt", target)).toEqual([]);
    }
  });
  it("macOS 不把反斜線字串（\\n、正規表示式）當路徑", () => {
    expect(findPathCandidates("printf a\\nb and C:\\x\\y", "mac")).toEqual([]);
  });
});

describe("hyperlinkTarget（OSC 8 超連結）", () => {
  it("http(s) 網址照原樣打開", () => {
    expect(hyperlinkTarget("https://2048-drab.vercel.app")).toEqual({
      kind: "url",
      url: "https://2048-drab.vercel.app",
    });
  });
  it("file:// 轉成本機路徑（解開 %20 等編碼，支援家目錄與 #L 行號）", () => {
    expect(hyperlinkTarget("file:///Users/a/my%20app/x.ts")).toEqual({
      kind: "path",
      path: "/Users/a/my app/x.ts",
    });
    expect(hyperlinkTarget("file://localhost/tmp/x")).toEqual({ kind: "path", path: "/tmp/x" });
    expect(hyperlinkTarget("file:///C:/Users/a/x.ts", "windows")).toEqual({
      kind: "path",
      path: "C:\\Users\\a\\x.ts",
    });
    expect(hyperlinkTarget("file://~/.gemini/scratch/wireframe.html")).toEqual({
      kind: "path",
      path: "~/.gemini/scratch/wireframe.html",
    });
    expect(hyperlinkTarget("file:///~/.gemini/scratch/wireframe.html")).toEqual({
      kind: "path",
      path: "~/.gemini/scratch/wireframe.html",
    });
    expect(hyperlinkTarget("file://~")).toEqual({ kind: "path", path: "~" });
    expect(hyperlinkTarget("~/.gemini/scratch/wireframe.html")).toEqual({
      kind: "path",
      path: "~/.gemini/scratch/wireframe.html",
    });
    expect(hyperlinkTarget("file://~/.gemini/wireframe.html", "windows")).toEqual({
      kind: "path",
      path: "~\\.gemini\\wireframe.html",
    });
    expect(hyperlinkTarget("file:///Users/a/App.tsx#L10-L20")).toEqual({
      kind: "path",
      path: "/Users/a/App.tsx",
      line: 10,
    });
    expect(hyperlinkTarget("file:///Users/a/App.tsx#L12C4")).toEqual({
      kind: "path",
      path: "/Users/a/App.tsx",
      line: 12,
      column: 4,
    });
  });
  it("其他協定、別台主機與壞掉的網址都不開", () => {
    expect(hyperlinkTarget("javascript:alert(1)")).toBeNull();
    expect(hyperlinkTarget("vscode://file/x")).toBeNull();
    expect(hyperlinkTarget("file://server/share/x")).toBeNull();
    expect(hyperlinkTarget("file://~other/x")).toBeNull();
    expect(hyperlinkTarget("file://~//server/share/x")).toBeNull();
    expect(hyperlinkTarget("file:///~//server/share/x")).toBeNull();
    expect(hyperlinkTarget("~//server/share/x")).toBeNull();
    expect(hyperlinkTarget("file:///%E0%A4%A")).toBeNull();
    expect(hyperlinkTarget("not a url")).toBeNull();
    expect(hyperlinkTarget("file:///tmp/x", "windows")).toBeNull();
  });
});

describe("有空白或括號的檔名", () => {
  const line =
    "  ~/Documents/slides/sources/261125-080-voice-qa/261125 080語音質檢 會議記錄（富邦版）.pdf";
  const full =
    "~/Documents/slides/sources/261125-080-voice-qa/261125 080語音質檢 會議記錄（富邦版）.pdf";

  it("從路徑開頭往後接，結尾有副檔名的都列為候選", () => {
    const paths = findPathCandidates(line).map((c) => c.path);
    expect(paths).toContain("~/Documents/slides/sources/261125-080-voice-qa/261125");
    expect(paths).toContain(full);
  });

  it("英文檔名的空白與半形括號、行號也可以", () => {
    const paths = findPathCandidates("see /tmp/My Notes (1).md:12 for details").map((c) => [
      c.path,
      c.line,
    ]);
    expect(paths).toContainEqual(["/tmp/My Notes (1).md", 12]);
  });

  it("不是路徑開頭的片段不往後接；遇到引號或逗號就停", () => {
    expect(findPathCandidates("README.md and notes.txt").map((c) => c.path)).toEqual([
      "README.md",
      "notes.txt",
    ]);
    const paths = findPathCandidates('"/tmp/a b", other.txt').map((c) => c.path);
    expect(paths).not.toContain('/tmp/a b", other.txt');
    expect(paths.every((p) => !p.includes(","))).toBe(true);
  });

  it("重疊的候選只留最長的存在路徑，不重疊的都留", () => {
    const found = findPathCandidates(`${line} 和 ./x.ts`);
    const exists = found.map((c) => c.path === full || c.path === "./x.ts");
    const kept = pickExisting(found, exists).map((i) => found[i].path);
    expect(kept).toEqual([full, "./x.ts"]);
    // 長的不存在時，短的照常
    const short = found.map((c) => c.path.endsWith("/261125"));
    expect(pickExisting(found, short).map((i) => found[i].path)).toEqual([
      "~/Documents/slides/sources/261125-080-voice-qa/261125",
    ]);
  });
});

describe("URL_REGEX（一般文字裡的網址）", () => {
  const urls = (text: string) => [...text.matchAll(new RegExp(URL_REGEX, "g"))].map((m) => m[0]);

  it("全形標點結束網址", () => {
    expect(urls("在 Safari 打開 http://localhost:8777。")).toEqual(["http://localhost:8777"]);
    expect(urls("見 https://example.com/a，然後")).toEqual(["https://example.com/a"]);
    expect(urls("「https://example.com/x」")).toEqual(["https://example.com/x"]);
    expect(urls("（https://example.com/y）")).toEqual(["https://example.com/y"]);
  });

  it("網址裡的中文字照樣保留，半形結尾標點照舊去掉", () => {
    expect(urls("https://zh.wikipedia.org/wiki/台北 好")).toEqual([
      "https://zh.wikipedia.org/wiki/台北",
    ]);
    expect(urls("see https://example.com/a?b=1.")).toEqual(["https://example.com/a?b=1"]);
  });
});

describe("findBareUrls（沒寫 https:// 的網址）", () => {
  const urls = (text: string) => findBareUrls(text).map((u) => u.url);

  it("認得網域與後面的路徑，全形標點結束", () => {
    expect(urls("說明頁 jot-list.com/about：不用登入")).toEqual(["https://jot-list.com/about"]);
    expect(urls("打開jot-list.com看看，或 claude.ai。")).toEqual([
      "https://jot-list.com",
      "https://claude.ai",
    ]);
    expect(urls("see (my-app.vercel.app/a?b=1#c), example.com.")).toEqual([
      "https://my-app.vercel.app/a?b=1#c",
      "https://example.com",
    ]);
  });

  it("起訖位置不含結尾標點", () => {
    expect(findBareUrls("x a.com/b.")).toEqual([{ start: 2, end: 9, url: "https://a.com/b" }]);
  });

  it("檔名、程式碼、email、App 與識別碼不算", () => {
    for (const text of [
      "README.md src/App.tsx:313 build.rs run.sh",
      "example.com.md example.community",
      "me@example.com git@github.com:a/b.git",
      "Argus.app /Applications/Argus.app/Contents com.example.app",
      "System.IO console.log 3.5 -a.com/x",
      "docs/example.com/index.html",
    ])
      expect(urls(text)).toEqual([]);
  });

  it(".app 網域：小寫且帶路徑，或三段以上才算", () => {
    expect(urls("linear.app/features dev.my-app.vercel.app dev.my-site.app/a")).toEqual([
      "https://linear.app/features",
      "https://dev.my-app.vercel.app",
      "https://dev.my-site.app/a",
    ]);
    expect(
      urls("this.app linear.app argus.app/Contents/MacOS Argus.app/x io.github.liang515.app"),
    ).toEqual([]);
  });

  it("完整網址交給 WebLinksAddon，不重複建立", () => {
    expect(urls("https://example.com/台foo.com http://a.b.com/?u=c.com")).toEqual([]);
  });
});

describe("isCutByWrap（網址被終端機折成兩行）", () => {
  const cut = (
    text: string,
    wrap: { fromPrevious?: boolean; toNext?: boolean; padded?: boolean },
  ) =>
    findBareUrls(text).map((u) =>
      isCutByWrap(text, u, { fromPrevious: false, toNext: false, padded: false, ...wrap }),
    );

  it("折到下一行：網址到行尾，或到行尾只剩標點", () => {
    for (const text of ["a.com/b", "a.com/index.", "a.com/a?", "a.com."])
      expect(cut(text, { toNext: true })).toEqual([true]);
    expect(cut("a.com/index.", {})).toEqual([false]);
  });

  it("行尾補白（下一個寬字元塞不下）：有路徑才可能接下去", () => {
    expect(cut("a.com/ ", { toNext: true, padded: true })).toEqual([true]);
    expect(cut("a.com ", { toNext: true, padded: true })).toEqual([false]);
  });

  it("網址在行中就結束，或後面是真的空白時不算", () => {
    expect(cut("a.com/b 說明", { toNext: true })).toEqual([false]);
    expect(cut("a.com/b ", { toNext: true })).toEqual([false]);
  });

  it("從上一行折下來：只有行首的算", () => {
    expect(cut("a.com/b c.com", { fromPrevious: true })).toEqual([true, false]);
  });
});

describe("isProseUrlHyperlink（Claude Code 把網址後面的中文也標進 OSC 8 連結）", () => {
  const osc = (uri: string) => `id=1;${uri}`;

  it("網址後面黏著全形標點和中文時要丟掉，交給一般網址偵測", () => {
    expect(
      isProseUrlHyperlink(osc("https://todo-list-tau-three-61.vercel.app/auth/sign-in，按「使用")),
    ).toBe(true);
    expect(isProseUrlHyperlink(";http://localhost:8777。")).toBe(true);
  });

  it("正常的連結照常保留", () => {
    expect(isProseUrlHyperlink(";https://example.com/a?b=1")).toBe(false);
    expect(isProseUrlHyperlink(";https://zh.wikipedia.org/wiki/台北")).toBe(false);
    expect(isProseUrlHyperlink(";file:///Users/me/a.ts")).toBe(false);
    expect(isProseUrlHyperlink(";")).toBe(false);
    expect(isProseUrlHyperlink("")).toBe(false);
  });
});

describe("markdownLinkTarget（側欄 Markdown 連結）", () => {
  it("http(s) 網址照原樣打開", () => {
    expect(markdownLinkTarget("https://example.com/a?b=1#top")).toEqual({
      kind: "url",
      url: "https://example.com/a?b=1#top",
    });
    expect(markdownLinkTarget("http://localhost:8777")).toEqual({
      kind: "url",
      url: "http://localhost:8777",
    });
  });

  it("file:// 支援 #L 行號、:行號:欄、家目錄與 %20 解碼", () => {
    expect(markdownLinkTarget("file:///Users/a/my%20app/App.tsx#L10-L20")).toEqual({
      kind: "path",
      path: "/Users/a/my app/App.tsx",
      line: 10,
    });
    expect(markdownLinkTarget("file:///Users/a/App.tsx#L12C4")).toEqual({
      kind: "path",
      path: "/Users/a/App.tsx",
      line: 12,
      column: 4,
    });
    expect(markdownLinkTarget("file:///Users/a/App.tsx:42:3")).toEqual({
      kind: "path",
      path: "/Users/a/App.tsx",
      line: 42,
      column: 3,
    });
    expect(markdownLinkTarget("file://~/.gemini/notes.md")).toEqual({
      kind: "path",
      path: "~/.gemini/notes.md",
    });
    expect(markdownLinkTarget("file:///C:/Users/a/App.tsx#L5", "windows")).toEqual({
      kind: "path",
      path: "C:\\Users\\a\\App.tsx",
      line: 5,
    });
  });

  it("相對、絕對、家目錄與不帶斜線的檔名（含行號與 #L）都認得", () => {
    expect(markdownLinkTarget("src/components/Sidebar.tsx")).toEqual({
      kind: "path",
      path: "src/components/Sidebar.tsx",
    });
    expect(markdownLinkTarget("src/components/Sidebar.tsx#L147")).toEqual({
      kind: "path",
      path: "src/components/Sidebar.tsx",
      line: 147,
    });
    expect(markdownLinkTarget("src/components/Sidebar.tsx:147:5")).toEqual({
      kind: "path",
      path: "src/components/Sidebar.tsx",
      line: 147,
      column: 5,
    });
    expect(markdownLinkTarget("App.tsx:42")).toEqual({
      kind: "path",
      path: "App.tsx",
      line: 42,
    });
    expect(markdownLinkTarget("App.tsx:42:3")).toEqual({
      kind: "path",
      path: "App.tsx",
      line: 42,
      column: 3,
    });
    expect(markdownLinkTarget("Makefile:10")).toEqual({
      kind: "path",
      path: "Makefile",
      line: 10,
    });
    expect(markdownLinkTarget("./HANDOFF.md")).toEqual({
      kind: "path",
      path: "./HANDOFF.md",
    });
    expect(markdownLinkTarget("README.md#installation")).toEqual({
      kind: "path",
      path: "README.md",
    });
    expect(markdownLinkTarget("docs/my%20notes.md#L3")).toEqual({
      kind: "path",
      path: "docs/my notes.md",
      line: 3,
    });
    expect(markdownLinkTarget("docs/100%.txt")).toEqual({
      kind: "path",
      path: "docs/100%.txt",
    });
    expect(markdownLinkTarget("~/Desktop/notes.md:8")).toEqual({
      kind: "path",
      path: "~/Desktop/notes.md",
      line: 8,
    });
  });

  it("Windows 支援磁碟代號與反斜線路徑，macOS 拒絕磁碟代號", () => {
    expect(markdownLinkTarget("C:\\proj\\src\\a.ts:12:3", "windows")).toEqual({
      kind: "path",
      path: "C:\\proj\\src\\a.ts",
      line: 12,
      column: 3,
    });
    expect(markdownLinkTarget("C:/proj/src/a.ts#L12", "windows")).toEqual({
      kind: "path",
      path: "C:/proj/src/a.ts",
      line: 12,
    });
    expect(markdownLinkTarget("~\\notes.md", "windows")).toEqual({
      kind: "path",
      path: "~\\notes.md",
    });
    expect(markdownLinkTarget("C:\\proj\\src\\a.ts:12:3", "mac")).toBeNull();
  });

  it("頁內錨點、網路路徑、不安全或不明協定一律拒絕", () => {
    expect(markdownLinkTarget("")).toBeNull();
    expect(markdownLinkTarget("#section")).toBeNull();
    expect(markdownLinkTarget("javascript:alert(1)")).toBeNull();
    expect(markdownLinkTarget("javascript:123")).toBeNull();
    expect(markdownLinkTarget("data:text/html,<h1>x</h1>")).toBeNull();
    expect(markdownLinkTarget("tel:12345")).toBeNull();
    expect(markdownLinkTarget("vscode://file/tmp/a.ts")).toBeNull();
    expect(markdownLinkTarget("sidecar://viewer")).toBeNull();
    expect(markdownLinkTarget("file:relative.txt")).toBeNull();
    expect(markdownLinkTarget("file://server/share/a.txt")).toBeNull();
    expect(markdownLinkTarget("//attacker/share/a.txt")).toBeNull();
    expect(markdownLinkTarget("\\\\attacker\\share\\a.txt")).toBeNull();
    expect(markdownLinkTarget("%2F%2Fattacker%2Fshare%2Fa.txt")).toBeNull();
    expect(markdownLinkTarget("~//attacker/share")).toBeNull();
    expect(markdownLinkTarget("~/%5Cattacker/share")).toBeNull();
    expect(markdownLinkTarget("~\\\\attacker\\share", "windows")).toBeNull();
  });
});
