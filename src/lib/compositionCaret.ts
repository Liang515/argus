import type { Terminal } from "@xterm/xterm";

/** 游標在組字文字裡的位置；選取範圍還沒更新或超出時收在文字範圍內。 */
export function caretOffset(selection: number, start: number, length: number): number {
  return Math.min(Math.max(selection - start, 0), length);
}

/** 組字文字換行時的左右邊界（單位：格） */
export interface InputMargins {
  /** 換行後從第幾格開始 */
  indent: number;
  /** 右邊留幾格不放字 */
  reserve: number;
}

/**
 * 從畫面內容判斷游標所在的輸入框怎麼換行，組字時才能和確定後的位置一致。
 * lineAt(0) 是游標那一行，lineAt(1) 是上一行，依此類推。
 *
 * agent 的輸入框每行都縮排 2 格；右邊留白是實測值（Claude Code 2.1.358 留 2 格，
 * agy 與 Codex 留 1 格）。Claude 的提示符號後面是不換行空格，不會和 shell 的 `❯ ` 混淆。
 */
export function inputMargins(lineAt: (above: number) => string | undefined): InputMargins {
  for (let above = 0; ; above++) {
    const line = lineAt(above);
    if (line === undefined) break;
    if (/^[❯!]\u00a0/.test(line)) return { indent: 2, reserve: 2 };
    if (/^[›>] /.test(line)) return { indent: 2, reserve: 1 };
    // 輸入很長時第一行會捲出輸入框，往上只找得到上框線
    if (above > 0 && line.startsWith("──")) return { indent: 2, reserve: 2 };
    if (line.trim() !== "" && !line.startsWith("  ")) break;
  }
  return { indent: 0, reserve: 0 };
}

export interface CellPosition {
  row: number;
  col: number;
}

/** 依每個字的寬度（格數）從 startCol 開始排，放不下就換到下一行的縮排位置。 */
export function layoutCells(
  widths: number[],
  startCol: number,
  cols: number,
  { indent, reserve }: InputMargins,
): CellPosition[] {
  let row = 0;
  let col = startCol;
  return widths.map((width) => {
    if (col + width > cols - reserve && (row === 0 || col > indent)) {
      row++;
      col = indent;
    }
    const position = { row, col };
    col += width;
    return position;
  });
}

/**
 * 組字多出 added 行、下方內容跟著往下移時，整個畫面要往上移幾行才放得下。
 * lastUsed 是畫面上最後一行有內容的位置；底下的空白行先拿來用。
 */
export function rowsToPushUp(lastUsed: number, added: number, rows: number): number {
  return Math.max(0, lastUsed + added + 1 - rows);
}

/** 確定組字後，agent 最慢多久會把字畫出來；超過就不再等。 */
const HOLD_MS = 250;

/** 字在終端機裡佔幾格；用 xterm 自己的寬度規則，和確定後的畫面一致。 */
function cellWidth(term: Terminal, char: string): number {
  const service = (
    term as unknown as {
      _core?: { unicodeService?: { getStringCellWidth?: (text: string) => number } };
    }
  )._core?.unicodeService;
  return service?.getStringCellWidth?.(char) ?? (char.charCodeAt(0) >= 0x1100 ? 2 : 1);
}

/**
 * 補強輸入法組字（還沒按 Enter 確定）時的畫面。只動畫面，不動 xterm 的組字與送字流程。
 * 要在 `term.open()` 之後呼叫。
 *
 * - 游標：xterm 只畫出文字、不畫游標，用左右鍵回頭選字時看不到停在哪個字，這裡補一條直線。
 * - 換行：xterm 把組字文字固定排成一行，超出右邊時隱藏輸入框也跟著變寬，瀏覽器為了露出
 *   輸入框的游標會把整個終端機往左捲。這裡照終端機的格子逐字排版，並把輸入框留在畫面內。
 * - 推開下方內容：agent 收到字之前不會加高輸入框，換出來的新行會壓在框線與狀態列上。這裡把
 *   游標下方的畫面複製一份、往下移，和確定後的樣子一致；不必認得各家輸入框的長相。
 */
export function showCompositionCaret(term: Terminal): () => void {
  const textarea = term.textarea;
  const view = term.element?.querySelector<HTMLElement>(".composition-view");
  const screen = term.element?.querySelector<HTMLElement>(".xterm-screen");
  if (!textarea || !view || !screen) return () => {};

  const caret = document.createElement("span");
  caret.className = "composition-caret";
  let composing = false;
  let start = 0;
  let text = "";

  // 終端機畫面的複本。WebGL 畫布只有剛畫完那一刻讀得到內容，所以每次重畫後就複製一份
  const frame = document.createElement("canvas");
  let frameReady = false;
  const copyFrame = () => {
    // 連結底線等其他圖層的 canvas 都有 class，只有 WebGL 畫布沒有；退回 DOM renderer 時找不到
    const source = screen.querySelector<HTMLCanvasElement>(":scope > canvas:not([class])");
    const context = source && frame.getContext("2d");
    frameReady = false;
    if (!source || !context || source.width === 0) return;
    // 指定尺寸會順便清空
    frame.width = source.width;
    frame.height = source.height;
    frame.style.width = `${source.clientWidth}px`;
    frame.style.height = `${source.clientHeight}px`;
    context.drawImage(source, 0, 0);
    frameReady = true;
  };

  /**
   * 游標下方到 lastUsed 的畫面複本，最上面一行對齊容器頂端；兩種 renderer 都沒有畫面時回傳 null。
   * 沒有 WebGL 時（分頁開太多或睡眠後，GPU 畫面會被系統收走）xterm 改用一行一個元素的 DOM
   * renderer，直接複製那幾行；放在同一個終端機裡，字型與顏色的樣式照樣適用。
   */
  const copyBelow = (cursorRow: number, lastUsed: number, cellH: number): HTMLElement | null => {
    const rows = screen.querySelector<HTMLElement>(":scope > .xterm-rows");
    if (rows) {
      const copy = rows.cloneNode(false) as HTMLElement;
      const lines = Array.from(rows.children).slice(cursorRow + 1, lastUsed + 1);
      copy.append(...lines.map((line) => line.cloneNode(true)));
      return copy;
    }
    if (!frameReady) return null;
    frame.style.top = `${-(cursorRow + 1) * cellH}px`;
    return frame;
  };

  // 換行的組字確定後，先留著畫面等 agent 畫出來，下方內容才不會縮回去又被推開
  let held: { x: number; y: number; timer: number } | undefined;
  const release = () => {
    if (!held) return;
    window.clearTimeout(held.timer);
    held = undefined;
    view.classList.remove("held");
    view.replaceChildren();
    resetLayout();
  };

  const resetLayout = () => {
    view.classList.remove("cells");
    view.style.width = "";
    textarea.style.marginLeft = textarea.style.marginTop = textarea.style.maxWidth = "";
    screen.style.transform = "";
  };

  const draw = () => {
    if (!composing || text === "") return;
    const buffer = term.buffer.active;
    const cursorLine = buffer.baseY + buffer.cursorY;
    const cursorRow = cursorLine - buffer.viewportY;
    if (cursorRow >= term.rows) return;

    const cellW = screen.clientWidth / term.cols;
    const cellH = screen.clientHeight / term.rows;
    const startCol = Math.min(buffer.cursorX, term.cols - 1);
    const chars = Array.from(text);
    const widths = chars.map((char) => cellWidth(term, char));
    const cells = layoutCells(
      widths,
      startCol,
      term.cols,
      inputMargins((above) =>
        above > cursorRow ? undefined : buffer.getLine(cursorLine - above)?.translateToString(true),
      ),
    );

    resetLayout();
    view.classList.add("cells");
    // 和 xterm 算的位置相同；自己設一次，才不會和下面的排版差一次更新
    view.style.left = textarea.style.left = `${startCol * cellW}px`;
    view.style.top = textarea.style.top = `${cursorRow * cellH}px`;

    const spans = chars.map((char, i) => {
      const span = document.createElement("span");
      span.className = "composition-cell";
      span.textContent = char;
      span.style.left = `${(cells[i].col - startCol) * cellW}px`;
      span.style.top = `${cells[i].row * cellH}px`;
      span.style.width = `${widths[i] * cellW}px`;
      span.style.height = `${cellH}px`;
      return span;
    });

    // 選取位置以 UTF-16 計，換算成第幾個字
    const offset = caretOffset(textarea.selectionStart, start, text.length);
    const index = Array.from(text.slice(0, offset)).length;
    const at = cells[Math.max(index - 1, 0)];
    const x = (at.col + (index === 0 ? 0 : widths[index - 1]) - startCol) * cellW;
    caret.style.left = `${x}px`;
    caret.style.top = `${at.row * cellH}px`;
    caret.style.height = `${cellH}px`;
    caret.style.backgroundColor = term.options.theme?.cursor ?? "currentColor";

    const last = cells[cells.length - 1];
    // 換出來的新行整行蓋住；第一行有已輸入的字，不能蓋
    const masks = Array.from({ length: last.row }, (_, i) => {
      const mask = document.createElement("span");
      mask.className = "composition-mask";
      mask.style.left = `${-startCol * cellW}px`;
      mask.style.top = `${(i + 1) * cellH}px`;
      mask.style.width = `${screen.clientWidth}px`;
      mask.style.height = `${cellH}px`;
      return mask;
    });
    // 游標下方原有的內容（框線、狀態列）移到新行底下
    let lastUsed = cursorRow;
    if (last.row > 0) {
      for (let row = term.rows - 1; row > cursorRow; row--) {
        if (buffer.getLine(buffer.viewportY + row)?.translateToString(true)) {
          lastUsed = row;
          break;
        }
      }
    }
    const copy = lastUsed > cursorRow ? copyBelow(cursorRow, lastUsed, cellH) : null;
    if (copy) {
      const below = document.createElement("span");
      below.className = "composition-mask";
      below.style.left = `${-startCol * cellW}px`;
      below.style.top = `${(last.row + 1) * cellH}px`;
      below.style.width = `${screen.clientWidth}px`;
      below.style.height = `${(lastUsed - cursorRow) * cellH}px`;
      below.append(copy);
      masks.push(below);
    }
    view.replaceChildren(...masks, ...spans, caret);

    if (last.row === 0) {
      // 字都是絕對定位，寬度要自己給；xterm 會讓輸入框跟著這個寬度
      const width = (last.col + widths[widths.length - 1] - startCol) * cellW;
      view.style.width = textarea.style.width = `${width}px`;
      return;
    }
    // 選字窗跟著輸入框走，所以縮成 1px 放在游標的位置
    textarea.style.maxWidth = "1px";
    textarea.style.marginLeft = `${Math.min(x, screen.clientWidth - 1 - startCol * cellW)}px`;
    textarea.style.marginTop = `${at.row * cellH}px`;
    // 底下放不下就整個畫面往上移，字和下方內容才不會被切掉
    const up = rowsToPushUp(copy ? lastUsed : cursorRow, last.row, term.rows);
    if (up > 0) screen.style.transform = `translateY(${-up * cellH}px)`;
  };
  const onStart = () => {
    release();
    composing = true;
    // 重畫一次，才有畫面可以複製
    term.refresh(0, term.rows - 1);
    text = "";
    // 和 xterm 一樣，組字從輸入框現有內容的尾端開始
    start = textarea.value.length;
  };
  const onUpdate = (e: CompositionEvent) => {
    text = e.data;
    // 字全刪光但還沒結束組字：沒有字可排，要把往上移的畫面放回原位
    if (text === "") {
      view.replaceChildren();
      resetLayout();
      return;
    }
    // 先排好版，瀏覽器才不會為了露出輸入框的游標而捲動畫面
    draw();
    // 事件發生時輸入框的內容與游標還沒更新，等這一輪處理完再畫一次游標
    window.setTimeout(draw, 0);
  };
  const onEnd = (e?: CompositionEvent) => {
    composing = false;
    text = "";
    frameReady = false;
    if (e?.data && view.querySelector(".composition-mask")) {
      const { cursorX: x, cursorY: y } = term.buffer.active;
      held = { x, y, timer: window.setTimeout(release, HOLD_MS) };
      view.classList.add("held");
      return;
    }
    view.replaceChildren();
    resetLayout();
  };
  const onRender = () => {
    if (held) {
      const { cursorX, cursorY } = term.buffer.active;
      if (cursorX !== held.x || cursorY !== held.y) release();
    }
    if (!composing) return;
    copyFrame();
    draw();
  };

  textarea.addEventListener("compositionstart", onStart);
  textarea.addEventListener("compositionupdate", onUpdate);
  textarea.addEventListener("compositionend", onEnd);
  // 只移動游標、文字沒變時不一定有 compositionupdate
  document.addEventListener("selectionchange", draw);
  // 接著打下一段時，上一段可能還沒顯示完；終端機游標移動或改寬度後要重排
  const rendered = term.onRender(onRender);
  return () => {
    textarea.removeEventListener("compositionstart", onStart);
    textarea.removeEventListener("compositionupdate", onUpdate);
    textarea.removeEventListener("compositionend", onEnd);
    document.removeEventListener("selectionchange", draw);
    rendered.dispose();
    release();
    onEnd();
  };
}

/**
 * 組字中按到 ⌘（例如 ⌘⇧4 截圖；Windows 是 Win 鍵）。xterm 只把 Shift／Ctrl／Alt 當成修飾鍵，
 * 遇到 ⌘ 會先把還沒確定的字送出，按 Enter 確定時又整段再送一次，所以這種按鍵不能交給它。
 */
export function isMetaWhileComposing(
  e: Pick<KeyboardEvent, "type" | "isComposing" | "key" | "metaKey">,
): boolean {
  return e.type === "keydown" && e.isComposing && (e.key === "Meta" || e.metaKey);
}
