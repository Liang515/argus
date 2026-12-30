import { Channel, invoke } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";
import { FitAddon } from "@xterm/addon-fit";
import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { type ILink, type ITheme, Terminal } from "@xterm/xterm";
import { type ActivityEvent, parseActivity } from "./activity";
import type { AgentId } from "./agents";
import { parseOsc52 } from "./clipboard";
import { isMetaWhileComposing, showCompositionCaret } from "./compositionCaret";
import { handleEditKeyEvent } from "./editKeys";
import {
  findBareUrls,
  findPathCandidates,
  hyperlinkTarget,
  isCutByWrap,
  isProseUrlHyperlink,
  lineText,
  pickExisting,
  URL_REGEX,
} from "./filePaths";
import { DEFAULT_FONT_SIZE } from "./fontSize";
import { repairAtlasAfterMerge } from "./glyphAtlas";
import { t } from "./i18n";
import { pastedPaths } from "./pastePaths";
import { ShellReadyQueue } from "./pendingInput";
import { isMac } from "./platform";
import { openPath } from "./project";
import {
  backgroundSessionId,
  type ClaudeStatus,
  CODEX_STATE_OSC,
  claudeStatusAfterKey,
  codexStatusAfterInput,
  DECK_OSC,
  isCodexPromptAnswer,
  isInterruptKey,
  isPromptAnswer,
  keepsBackground,
  looksLikeAgyInterrupted,
  looksLikeAgyPermissionPrompt,
  looksLikeAgyReady,
  looksLikePermissionPrompt,
  parseArgusOsc,
  parseCodexState,
  stripAnsi,
} from "./status";
import { shortcutAction } from "./tabs";
import { BUILT_IN } from "./themes";

const ENTER_DELAY_MS = 80;
/** 送出 claude --resume 後留意「背景執行中」訊息的時間（包含在清單裡挑對話的時間） */
const RESUME_WATCH_MS = 120_000;
/** 偵測到後最多等 shell 回到前景的次數與間隔 */
const ATTACH_RETRIES = 10;
const ATTACH_RETRY_MS = 200;

/** 備援偵測保留的尾端文字長度，避免提示字被切在兩批輸出之間（也容納寬視窗的整排分隔線）。 */
const FALLBACK_TAIL = 1000;
/** agy 確認畫面的標題和選單之間隔著整段指令，保留長一點。 */
const AGY_PROMPT_TAIL = 4000;

/** 按下中斷鍵後，多久內出現的中斷訊息才算數（agy 實測約 0.1 秒內印出）。 */
const AGY_INTERRUPT_MS = 5000;

const ACTIVITY_TAG = "argus-activity;";

/** 新開的分頁用目前選的配色（App 啟動與切換配色時更新）。 */
let currentTheme: ITheme = BUILT_IN.argus.terminal;

/** 連結要按住 ⌘（Windows：Ctrl）再點才開，一般點擊留給選取文字。 */
function linkModifier(event: MouseEvent): boolean {
  return isMac ? event.metaKey : event.ctrlKey;
}

export function setDefaultTerminalTheme(theme: ITheme) {
  currentTheme = theme;
}

/** 新開的分頁用目前的字體大小（⌘＋／⌘－ 調整時更新）。 */
let currentFontSize = DEFAULT_FONT_SIZE;

const TERMINAL_FONT = '"SF Mono", Menlo, Monaco, "PingFang TC", monospace';
/** 字型最多等這麼久；載不到就照常開，用備用字型。 */
const FONT_WAIT_MS = 1000;
let terminalFontReady: Promise<void> | null = null;

/**
 * WebView 第一次用到 SF Mono 才載入。xterm 開啟時若還沒載好，會用 Menlo 量字寬、
 * 建 WebGL 字形快取，之後也不會更新，所以第一個分頁的字會比其他分頁寬、細。
 */
function waitForTerminalFont(): Promise<void> {
  terminalFontReady ??= Promise.race([
    document.fonts.load(`${currentFontSize}px "SF Mono"`).then(() => {}),
    new Promise<void>((resolve) => window.setTimeout(resolve, FONT_WAIT_MS)),
  ]).catch(() => {});
  return terminalFontReady;
}

export function setDefaultFontSize(size: number) {
  currentFontSize = size;
}

function toBytes(data: unknown): Uint8Array | string {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Array.isArray(data)) return Uint8Array.from(data);
  return String(data);
}

/**
 * 一個分頁的終端機：xterm 實例與後端 PTY 的連線。
 * 生命週期獨立於 React，切換分頁時只是隱藏，不會中斷背景 shell。
 */
export class TerminalSession {
  readonly element = document.createElement("div");
  private readonly term: Terminal;
  private readonly fitAddon = new FitAddon();
  private opened = false;
  /** 已經掛上 DOM、正在等字型載入後開啟 */
  private opening = false;
  /** 開啟前就被要求 focus（切到這個分頁），開好後補上 */
  private focusOnOpen = false;
  private removeCompositionCaret = () => {};
  private running = false;
  private disposed = false;
  private status: ClaudeStatus = "off";
  private agent: AgentId = "claude";
  /** 在這個時間之前，留意「對話在背景執行中」的訊息（Argus 剛送出 claude --resume） */
  private resumeWatchUntil = 0;
  private resumeTail = "";
  /** 最近一次由 Argus 啟動的 agent：沒有 hook 的 agent（Codex）靠文字偵測時，用它標示燈號。 */
  private lastLaunched: AgentId = "claude";
  /** 收過 hook 訊號後就以 hook 為準，不再用文字比對。 */
  private hooksSeen = false;
  /** Codex 自己回報的最新狀態（OSC 7501）；null 代表沒收過，改用按鍵與畫面文字推測。 */
  private codexState: ClaudeStatus | null = null;
  /** 目前的「等待確認」是從畫面文字看出來的 agy 確認選單（不是 hook 送的） */
  private agyPromptShown = false;
  /** 跳出 agy 確認選單之前的燈號：主 agent 在等子代理時是綠燈，回答完要回到綠燈 */
  private agyPromptFrom: ClaudeStatus = "running";
  /** 最近一輪結束時背景還有工作在跑 */
  private backgroundBusy = false;
  private agyTail = "";
  /** 在這個時間之前，留意 agy 的中斷訊息（使用者剛按了 Esc 或 Ctrl+C） */
  private agyInterruptUntil = 0;
  private readonly decoder = new TextDecoder();
  private tail = "";
  /** shell 印出 prompt 就緒前先排隊，避免指令在 ZLE 啟動前被 kernel echo 成多餘一行與反白 %。 */
  private readonly readyQueue = new ShellReadyQueue(({ text, submit, onSent }) => {
    if (!this.running || this.disposed) return;
    if (submit) this.run(text);
    else {
      this.send(text);
      this.focus();
    }
    onSent?.();
  });

  constructor(
    readonly id: string,
    readonly cwd: string,
    private readonly onStatus: (id: string, status: ClaudeStatus, agent: AgentId) => void,
    /** agent：送出這筆活動的 agent（hook 先送燈號再送活動，收到時已經知道是誰） */
    private readonly onActivity: (
      id: string,
      event: ActivityEvent,
      agent: AgentId,
    ) => void = () => {},
  ) {
    this.element.style.height = "100%";
    this.term = new Terminal({
      allowProposedApi: true,
      fontFamily: TERMINAL_FONT,
      fontSize: currentFontSize,
      lineHeight: 1.15,
      scrollback: 10000,
      // 只有正在打字的分頁閃游標（見 setBlink），背景分頁不必一直重繪
      cursorBlink: false,
      macOptionIsMeta: true,
      theme: currentTheme,
      // 程式用 OSC 8 標的超連結（agy 等）：xterm 預設會跳瀏覽器確認框再 window.open，
      // 在 App 裡打不開，所以自己處理；和其他連結一樣要 ⌘（Windows：Ctrl）＋點擊
      linkHandler: {
        allowNonHttpProtocols: true,
        activate: (event, uri) => {
          if (!linkModifier(event)) return;
          const target = hyperlinkTarget(uri);
          if (target?.kind === "url") void openUrl(target.url).catch(() => {});
          else if (target?.kind === "path")
            void openPath(target.path, event.altKey, target.line, target.column).catch(() => {});
        },
      },
    });
    this.term.loadAddon(this.fitAddon);
    // 網址和檔案路徑一樣要 ⌘＋點擊才開，一般點擊留給選取文字；只開 http(s)
    this.term.loadAddon(
      new WebLinksAddon(
        (event, uri) => {
          if (linkModifier(event) && /^https?:\/\//i.test(uri)) void openUrl(uri);
        },
        { urlRegex: URL_REGEX },
      ),
    );
    // 寬度要和 agent（string-width）及 macOS「終端機」一致：⚠️ 這類「符號＋表情變體」算 2 格。
    // 舊的 Unicode 11 規則算 1 格，長對話重畫時會整個偏一行（接回對話時輸入框多一行空白）。
    this.term.loadAddon(new UnicodeGraphemesAddon());
    this.term.registerLinkProvider({
      provideLinks: (y, callback) => void this.pathLinks(y).then(callback),
    });
    // 把後面中文也吃進去的 OSC 8 網址連結不建立（回傳 true 就不交給 xterm），
    // 改由 WebLinksAddon 找出正確範圍的網址；其他 OSC 8 照常交給 xterm
    this.term.parser.registerOscHandler(8, (data) => isProseUrlHyperlink(data));
    this.term.parser.registerOscHandler(DECK_OSC, (data) => {
      this.handleHookOsc(data);
      return true;
    });

    this.term.parser.registerOscHandler(CODEX_STATE_OSC, (data) => {
      this.handleCodexState(parseCodexState(data));
      return true;
    });

    // 終端機裡的程式（例如 Claude Code 選取文字後）請我們寫入剪貼簿；只寫不讀，見 clipboard.ts
    this.term.parser.registerOscHandler(52, (data) => {
      const text = parseOsc52(data);
      if (text !== null) void writeText(text).catch(() => {});
      return true;
    });

    // 比 xterm 先收到 paste：剪貼簿裡是 Finder／檔案總管複製的檔案時改貼完整路徑（WebView 只給檔名）
    this.element.addEventListener("paste", (e) => this.handlePaste(e), true);

    this.term.attachCustomKeyEventHandler((e) => {
      // App 快捷鍵不送進 shell，交給 window 上的監聽處理
      if (shortcutAction(e)) return false;
      // ⌘← ⌘→ ⇧↩ 等編輯鍵：keydown 時送對應按鍵，其他事件也攔下，避免重複輸入
      const passThrough = handleEditKeyEvent(
        e,
        (edit) => {
          if (edit.type === "select-all") this.term.selectAll();
          else if (edit.type === "copy") {
            const text = this.term.getSelection();
            // 直接寫系統剪貼簿：WebView2 的 navigator.clipboard 不一定允許
            if (text) void writeText(text).catch(() => {});
            this.term.clearSelection();
          } else if (edit.type === "send" && this.running) this.send(edit.data);
        },
        this.term.hasSelection(),
      );
      if (!passThrough) return false;
      return !isMetaWhileComposing(e);
    });
    this.term.onData((data) => {
      // 舊版 Codex 只有回合完成通知：提交下一個提示詞時立刻把上一輪的綠燈切回執行中。
      // 會自己回報狀態的版本不用猜。
      if (this.agent === "codex" && this.codexState === null) {
        const next = codexStatusAfterInput(this.status, data);
        if (next) this.setStatus(next, "codex");
      }
      if (this.status === "needs-input" && this.codexState === null) {
        if (this.agent === "codex") {
          // Codex 沒有確認完成 hook：回答確認後清掉紅燈，方向鍵移動選項不提早清掉
          if (isCodexPromptAnswer(data)) this.setStatus("off", "codex");
        } else if (!this.hooksSeen) {
          this.setStatus("off");
        } else if (this.agent === "claude") {
          const next = claudeStatusAfterKey(data);
          if (next) this.setStatus(next);
        }
      }
      // 回答了 agy 的確認就回到執行中，不必等指令跑完的 hook
      if (this.agyPromptShown && isPromptAnswer(data)) this.setStatus(this.agyPromptFrom, "agy");
      if (this.agent === "agy" && isInterruptKey(data)) {
        // 從按鍵之後的輸出開始看，畫面上先前的中斷訊息不算
        this.agyTail = "";
        this.agyInterruptUntil = Date.now() + AGY_INTERRUPT_MS;
      }
      if (this.running) this.send(data);
      else if (data === "\r") void this.start();
    });
    this.term.onResize(({ cols, rows }) => {
      if (this.running) void invoke("pty_resize", { id: this.id, cols, rows }).catch(() => {});
    });
  }

  /**
   * hook 送來的 OSC 7777 內容（`7777;` 之後的部分）。macOS 經終端機輸出送達；
   * Windows 經 named pipe 由後端以 `argus-hook` 事件轉來，內容相同。
   */
  handleHookOsc(data: string) {
    // 側欄「活動」的摘要（hook 和燈號一起送）
    if (data.startsWith(ACTIVITY_TAG)) {
      const event = parseActivity(data.slice(ACTIVITY_TAG.length));
      if (event?.k === "stop") this.backgroundBusy = Boolean(event.background?.length);
      if (event) this.onActivity(this.id, event, this.agent);
      return;
    }
    const parsed = parseArgusOsc(data);
    if (parsed) {
      if (parsed.agent !== "codex") this.codexState = null;
      // 上一輪的完成通知晚到、Codex 已經在跑下一輪：以 Codex 自己回報的為準
      else if (this.codexState === "running" || this.codexState === "needs-input") return;
      // 收到 off（例如 Claude SessionEnd 正常結束）代表 agent 已退出，重設 hooksSeen，
      // 同一個分頁之後改開 agy 或 Codex 才不會被擋掉而失去文字備援偵測。
      this.hooksSeen = parsed.status !== "off";
      // 有 hook 事件代表 Claude 已經在這個分頁跑起來了，不必再等「背景執行中」的訊息
      this.resumeWatchUntil = 0;
      this.agyTail = "";
      if (parsed.status !== "running") this.agyInterruptUntil = 0;
      this.setStatus(parsed.status, parsed.agent);
    }
  }

  private handleCodexState(status: ClaudeStatus | null) {
    if (!status || (status === "off" && this.codexState === null)) return;
    this.codexState = status === "off" ? null : status;
    this.hooksSeen = status !== "off";
    // 答完後一打字 Codex 就回報 idle；和其他 agent 一致，綠燈留到送出下一題
    if (status === "idle" && this.status === "done" && this.agent === "codex") return;
    this.setStatus(status, "codex");
  }

  /** 第一次掛到 DOM 時才開啟 xterm 與 PTY（需要實際尺寸）。 */
  attach(host: HTMLElement) {
    if (this.element.parentElement !== host) host.appendChild(this.element);
    if (this.opening || this.opened || this.disposed) return;
    this.opening = true;
    void waitForTerminalFont().then(() => this.open());
  }

  private open() {
    if (this.disposed) return;
    this.opened = true;
    this.term.open(this.element);
    this.removeCompositionCaret = showCompositionCaret(this.term);
    try {
      const webgl = new WebglAddon();
      // GPU 掉了（睡眠、開發版熱更新）就退回 DOM renderer；兩者字寬不同，要重量欄數，
      // 否則畫面會比容器寬、蓋到側欄
      webgl.onContextLoss(() => {
        webgl.dispose();
        this.fit();
        // DOM renderer 若在下一幀才重算完字寬，再補一次 fit
        requestAnimationFrame(() => {
          if (!this.disposed) this.fit();
        });
      });
      repairAtlasAfterMerge(webgl, () => {
        if (!this.disposed) this.term.refresh(0, this.term.rows - 1);
      });
      this.term.loadAddon(webgl);
    } catch {
      // WebGL 不可用時退回預設 DOM renderer
    }
    this.fit();
    if (this.focusOnOpen) this.term.focus();
    void this.start();
  }

  fit() {
    if (!this.opened || this.element.clientWidth === 0) return;
    const { cols, rows } = this.term;
    this.fitAddon.fit();
    if (this.term.cols !== cols || this.term.rows !== rows) {
      this.flushRender();
    }
  }

  /**
   * xterm 調整欄數時，WebglRenderer 會立刻改掉 canvas 的 CSS 寬度，但實際重繪排在下一個 rAF。
   * WKWebView 在這 1 幀空檔會把舊畫布橫向拉長或壓縮到新寬度；趁瀏覽器合成前同步畫完這一幀，
   * 同時取消排隊中的 rAF 避免重複繪製。
   */
  private flushRender() {
    const debouncer = (
      this.term as unknown as {
        _core?: {
          _renderService?: {
            _renderDebouncer?: {
              _animationFrame?: number;
              _innerRefresh?: () => void;
            };
          };
        };
      }
    )._core?._renderService?._renderDebouncer;
    if (!debouncer || typeof debouncer._innerRefresh !== "function") return;
    if (debouncer._animationFrame !== undefined) {
      window.cancelAnimationFrame(debouncer._animationFrame);
      debouncer._animationFrame = undefined;
    }
    debouncer._innerRefresh();
  }

  focus() {
    if (!this.opened) {
      this.focusOnOpen = true;
      return;
    }
    this.term.focus();
  }

  setTheme(theme: ITheme) {
    this.term.options.theme = theme;
  }

  /** 改字體大小後重新排版，終端機欄數變了也會通知 shell 和 agent。 */
  setFontSize(size: number) {
    if (this.term.options.fontSize === size) return;
    this.term.options.fontSize = size;
    this.fit();
  }

  setBlink(on: boolean) {
    if (this.term.options.cursorBlink !== on) this.term.options.cursorBlink = on;
  }

  /**
   * 輸入一行指令並送出（shell 或 Claude 的輸入框都適用）。
   * Enter 稍後才送：整串一起送會被 Claude 當成貼上，Enter 變成換行而不是送出。
   */
  run(command: string) {
    if (this.running) {
      this.send(command);
      window.setTimeout(() => this.send("\r"), ENTER_DELAY_MS);
    }
    this.focus();
  }

  /** 把文字當成貼上送進終端機（程式開了 bracketed paste 時會包起來），例如拖進來的檔案路徑。 */
  /** 貼進輸入框；終端機已結束而沒貼成時回傳 false。 */
  paste(text: string): boolean {
    if (!text || !this.running) return false;
    this.term.paste(text);
    this.focus();
    return true;
  }

  /**
   * Finder 複製檔案時，剪貼簿的文字只有檔名，圖片則是檔案圖示；改貼完整路徑，
   * agent（Claude Code）才讀得到真正的檔案。沒有檔案時照常貼文字。
   * Windows 檔案總管複製的檔案連檔名文字都沒有；只有剪貼簿含檔案時才接手，貼文字仍由 xterm 處理。
   */
  private handlePaste(e: ClipboardEvent) {
    if (!isMac && !e.clipboardData?.types.includes("Files")) return;
    const text = e.clipboardData?.getData("text/plain") ?? "";
    e.preventDefault();
    e.stopImmediatePropagation();
    void invoke<string[]>("clipboard_file_paths")
      .catch(() => [])
      .then((paths) => {
        // 文字是空的（例如剪貼簿只有截圖）也要送：xterm 會送出空的 bracketed paste，
        // Claude Code 收到後才會去讀剪貼簿裡的圖片
        const data = paths.length > 0 ? pastedPaths(paths) : text;
        if (this.running) this.term.paste(data);
      });
  }

  /**
   * 接下來幾秒留意 `claude --resume` 的回應：要接續的對話若已經在背景執行
   * （例如之前關掉 Argus 時 Claude 還在工作），自動改用 `claude attach` 接上。
   */
  watchResume() {
    this.resumeWatchUntil = Date.now() + RESUME_WATCH_MS;
    this.resumeTail = "";
  }

  /**
   * 等 `claude --resume` 退回 shell 再送 `claude attach`。前景還有程式（例如 Claude 正常接上了對話）
   * 就不送，避免把指令打進正在進行的對話裡。
   */
  private async attachWhenShellIsBack(id: string) {
    for (let i = 0; i < ATTACH_RETRIES; i++) {
      await new Promise((r) => window.setTimeout(r, ATTACH_RETRY_MS));
      const busy = await invoke<boolean>("pty_is_busy", { id: this.id }).catch(() => true);
      if (!busy) {
        this.run(`claude attach ${id}`);
        return;
      }
    }
  }

  /** 記下這個分頁接下來啟動的是哪個 agent（給沒有 hook 的 agent 標燈號用）。 */
  launched(agent: AgentId, running = false) {
    this.lastLaunched = agent;
    // 只有真的帶著初始提示詞啟動（例如請新分頁 Codex 直接開始審查）才先標執行中；
    // 一般開啟 codex / codex resume 會停在輸入框待命，不假裝執行中。
    if (running) this.setStatus("running", agent);
  }

  /** 和 run 一樣，但 shell 還沒就緒時先排隊，等 prompt 出現後再送。 */
  runWhenReady(command: string, onSent?: () => void) {
    this.readyQueue.enqueue({ text: command, submit: true, onSent });
  }

  /** 只把指令打好、不按 Enter，讓使用者確認後自己執行（例如從網路下載的安裝指令）。 */
  typeWhenReady(command: string) {
    this.readyQueue.enqueue({ text: command, submit: false });
  }

  handleExit() {
    if (!this.running) return;
    this.running = false;
    this.hooksSeen = false;
    this.readyQueue.reset();
    this.setStatus("off");
    this.term.write(`\r\n\x1b[2m${t("term.exited")}\x1b[0m\r\n`);
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.readyQueue.reset();
    void invoke("pty_kill", { id: this.id }).catch(() => {});
    this.removeCompositionCaret();
    this.term.dispose();
    this.element.remove();
  }

  /**
   * agent 已經離開（例如 agy 沒有結束事件、Claude 當掉），但燈號還停在舊狀態時，
   * 由外部確認 shell 已回到前景後呼叫，把狀態清掉。
   */
  clearStaleStatus() {
    this.hooksSeen = false;
    this.codexState = null;
    this.setStatus("off", this.agent);
  }

  /**
   * 這一行裡確實存在的檔案路徑變成連結（相對路徑以分頁的專案資料夾為準）。
   * ⌘＋點擊開啟（資料夾開在 Finder），⌘⌥＋點擊在 Finder 顯示；一般點擊留給選取文字。
   * 沒寫 https:// 的網址（`jot-list.com/about`）也在這裡處理：同名的檔案存在時以檔案為準。
   */
  private async pathLinks(y: number): Promise<ILink[] | undefined> {
    const line = this.term.buffer.active.getLine(y - 1);
    if (!line) return undefined;
    const cells = Array.from({ length: line.length }, (_, x) => line.getCell(x)).filter(
      (c) => c !== undefined,
    );
    const { text, col, width } = lineText(cells);
    const found = findPathCandidates(text);
    const last = cells[cells.length - 1];
    const wrap = {
      fromPrevious: line.isWrapped,
      toNext: this.term.buffer.active.getLine(y)?.isWrapped ?? false,
      padded: last?.getWidth() === 1 && last.getChars() === "",
    };
    const bareUrls = findBareUrls(text).filter((u) => !isCutByWrap(text, u, wrap));
    if (found.length === 0 && bareUrls.length === 0) return undefined;
    const resolved =
      found.length === 0
        ? []
        : await invoke<({ path: string; isDir: boolean } | null)[]>("resolve_paths", {
            base: this.cwd,
            candidates: found.map((c) => c.path),
          }).catch(() => []);
    const links: ILink[] = [];
    const rangeOf = (start: number, end: number) => ({
      start: { x: col[start] + 1, y },
      end: { x: col[end - 1] + width[end - 1], y },
    });
    const files: { start: number; end: number }[] = [];
    // 有空白的檔名會同時有長短幾個候選，重疊的只留最長的存在路徑
    for (const i of pickExisting(
      found,
      found.map((_, i) => Boolean(resolved[i])),
    )) {
      const c = found[i];
      const target = resolved[i];
      if (!target) continue;
      files.push(c);
      links.push({
        range: rangeOf(c.start, c.end),
        text: text.slice(c.start, c.end),
        decorations: { underline: true, pointerCursor: true },
        activate: (event) => {
          if (!linkModifier(event)) return;
          void openPath(target.path, event.altKey, c.line, c.column).catch(() => {});
        },
      });
    }
    for (const u of bareUrls) {
      if (files.some((f) => u.start < f.end && f.start < u.end)) continue;
      links.push({
        range: rangeOf(u.start, u.end),
        text: text.slice(u.start, u.end),
        decorations: { underline: true, pointerCursor: true },
        activate: (event) => {
          if (linkModifier(event)) void openUrl(u.url).catch(() => {});
        },
      });
    }
    return links.length > 0 ? links : undefined;
  }

  /** agent 預設 Claude：文字備援偵測只認得 Claude 的權限提示。 */
  private setStatus(status: ClaudeStatus, agent: AgentId = "claude") {
    this.agyPromptShown = false;
    if (!keepsBackground(status, agent)) this.backgroundBusy = false;
    if (status === this.status && agent === this.agent) return;
    this.status = status;
    this.agent = agent;
    this.onStatus(this.id, status, agent);
  }

  private receive(data: unknown) {
    const bytes = toBytes(data);
    const watching = Date.now() < this.resumeWatchUntil;
    // agy 沒有「等待確認」的 hook 事件：agy 在跑時仍要看畫面有沒有跳出確認選單
    const agy = this.hooksSeen && this.agent === "agy";
    // 舊版 Codex 沒有等待確認的訊號：即使已收過完成通知，也繼續從畫面文字偵測確認提示。
    const codex =
      this.codexState === null &&
      (this.agent === "codex" || (!this.hooksSeen && this.lastLaunched === "codex"));
    if (this.hooksSeen && !watching && !agy && !codex && this.readyQueue.isReady) {
      this.term.write(bytes);
      return;
    }
    const text = typeof bytes === "string" ? bytes : this.decoder.decode(bytes, { stream: true });
    const chunk = stripAnsi(text);
    // 同一批輸出裡的 hook 燈號（OSC）要等 xterm 解析完才生效，畫面比對排在它之後
    this.term.write(bytes, agy ? () => this.watchAgyPrompt(chunk) : undefined);
    if (!this.readyQueue.isReady) this.readyQueue.noteOutput(chunk);
    if (watching) {
      this.resumeTail = (this.resumeTail + chunk).slice(-FALLBACK_TAIL);
      const id = backgroundSessionId(this.resumeTail);
      if (id) {
        this.resumeWatchUntil = 0;
        this.resumeTail = "";
        void this.attachWhenShellIsBack(id);
      }
    }
    if (this.hooksSeen && !codex) return;
    const plain = (this.tail + chunk).slice(-FALLBACK_TAIL * 2);
    if (looksLikePermissionPrompt(plain)) {
      this.setStatus("needs-input", codex ? "codex" : this.lastLaunched);
      this.tail = "";
    } else if (this.status === "off" && !this.hooksSeen && looksLikeAgyReady(plain)) {
      // agy 剛開、還沒對話：hook 還沒來，先亮待命灰燈（和 Claude 一啟動就亮一致）
      this.setStatus("idle", "agy");
      this.tail = "";
    } else {
      this.tail = plain.slice(-FALLBACK_TAIL);
    }
  }

  /** agy 執行中跳出權限確認時亮紅燈、被使用者中斷時亮綠燈（hook 都不會通知）。 */
  private watchAgyPrompt(chunk: string) {
    // 主 agent 已經停下來等子代理時，跳出的確認是子代理要的，一樣要亮紅燈
    const waiting = this.status === "done" && this.backgroundBusy;
    if (this.agent !== "agy" || (this.status !== "running" && !waiting)) return;
    this.agyTail = (this.agyTail + chunk).slice(-AGY_PROMPT_TAIL);
    if (Date.now() < this.agyInterruptUntil && looksLikeAgyInterrupted(this.agyTail)) {
      this.agyTail = "";
      this.agyInterruptUntil = 0;
      this.setStatus("done", "agy");
    } else if (looksLikeAgyPermissionPrompt(this.agyTail)) {
      this.agyTail = "";
      this.agyPromptFrom = this.status;
      this.setStatus("needs-input", "agy");
      this.agyPromptShown = true;
    }
  }

  private send(data: string) {
    void invoke("pty_write", { id: this.id, data }).catch(() => {});
  }

  private async start() {
    if (this.disposed) return;
    const onData = new Channel<unknown>();
    onData.onmessage = (data) => this.receive(data);
    this.running = true;
    try {
      const cwdMissing = await invoke<boolean>("pty_spawn", {
        id: this.id,
        cwd: this.cwd,
        cols: this.term.cols,
        rows: this.term.rows,
        onData,
      });
      if (this.disposed) return;
      if (cwdMissing) {
        this.term.write(`\x1b[33m${t("term.cwdMissing", { path: this.cwd })}\x1b[0m\r\n`);
      }
      // 建立 PTY 的期間若視窗或側欄改變大小，那次 pty_resize 會因為 PTY 還不存在而失敗，
      // agent 就一直用舊寬度排版、重畫時留下殘影。建好後補送一次目前尺寸（尺寸沒變時不會通知程式）。
      void invoke("pty_resize", {
        id: this.id,
        cols: this.term.cols,
        rows: this.term.rows,
      }).catch(() => {});
      this.readyQueue.markSpawned();
    } catch (err) {
      this.running = false;
      this.readyQueue.reset();
      this.term.write(`\r\n\x1b[31m${t("term.startFailed", { err: String(err) })}\x1b[0m\r\n`);
    }
  }
}
