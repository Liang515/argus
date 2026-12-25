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
    view.replaceChildren(...spans, caret);

    const last = cells[cells.length - 1];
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
    // 換行後超出底部就整個畫面往上移，字才不會被切掉
    const hidden = cursorRow + last.row + 1 - term.rows;
    if (hidden > 0) screen.style.transform = `translateY(${-hidden * cellH}px)`;
  };
  const onStart = () => {
    composing = true;
    text = "";
    // 和 xterm 一樣，組字從輸入框現有內容的尾端開始
    start = textarea.value.length;
  };
  const onUpdate = (e: CompositionEvent) => {
    text = e.data;
    // 先排好版，瀏覽器才不會為了露出輸入框的游標而捲動畫面
    draw();
    // 事件發生時輸入框的內容與游標還沒更新，等這一輪處理完再畫一次游標
    window.setTimeout(draw, 0);
  };
  const onEnd = () => {
    composing = false;
    text = "";
    view.replaceChildren();
    resetLayout();
  };

  textarea.addEventListener("compositionstart", onStart);
  textarea.addEventListener("compositionupdate", onUpdate);
  textarea.addEventListener("compositionend", onEnd);
  // 只移動游標、文字沒變時不一定有 compositionupdate
  document.addEventListener("selectionchange", draw);
  // 接著打下一段時，上一段可能還沒顯示完；終端機游標移動或改寬度後要重排
  const rendered = term.onRender(draw);
  return () => {
    textarea.removeEventListener("compositionstart", onStart);
    textarea.removeEventListener("compositionupdate", onUpdate);
    textarea.removeEventListener("compositionend", onEnd);
    document.removeEventListener("selectionchange", draw);
    rendered.dispose();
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
