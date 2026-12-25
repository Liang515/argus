import type { Terminal } from "@xterm/xterm";

/** 游標在組字文字裡的位置；選取範圍還沒更新或超出時收在文字範圍內。 */
export function caretOffset(selection: number, start: number, length: number): number {
  return Math.min(Math.max(selection - start, 0), length);
}

/**
 * 補強輸入法組字（還沒按 Enter 確定）時的畫面。只動畫面，不動 xterm 的組字與送字流程。
 * 要在 `term.open()` 之後呼叫。
 *
 * - 游標：xterm 只畫出文字、不畫游標，用左右鍵回頭選字時看不到停在哪個字，這裡補一條直線。
 * - 換行：xterm 把組字文字固定排成一行，超出右邊時隱藏輸入框也跟著變寬，瀏覽器為了露出
 *   輸入框的游標會把整個終端機往左捲。這裡讓文字從下一行開頭接著排，並把輸入框留在畫面內。
 */
export function showCompositionCaret(term: Terminal): () => void {
  const textarea = term.textarea;
  const view = term.element?.querySelector<HTMLElement>(".composition-view");
  const screen = term.element?.querySelector<HTMLElement>(".xterm-screen");
  if (!textarea || !view || !screen) return () => {};

  // 文字包一層，換行後黑底才只墊在字後面，不會蓋掉同一行前面已經輸入的內容
  const content = document.createElement("span");
  content.className = "composition-text";
  const caret = document.createElement("span");
  caret.className = "composition-caret";
  let composing = false;
  let start = 0;

  const resetLayout = () => {
    view.classList.remove("wrapped");
    view.style.marginLeft = view.style.width = view.style.textIndent = "";
    textarea.style.marginLeft = textarea.style.marginTop = textarea.style.maxWidth = "";
    screen.style.transform = "";
  };

  const draw = () => {
    if (!composing) return;
    // xterm 每次更新文字都會清空內容，所以要重新包起來
    if (view.firstChild instanceof Text) {
      content.replaceChildren(view.firstChild);
      view.replaceChildren(content, caret);
    }
    const text = content.firstChild;
    if (content.parentNode !== view || !(text instanceof Text) || text.length === 0) return;

    resetLayout();
    const left = Number.parseFloat(view.style.left) || 0;
    const cellHeight = Number.parseFloat(view.style.lineHeight) || view.offsetHeight;
    const wrapped = left + content.getBoundingClientRect().width > screen.clientWidth;
    if (wrapped) {
      // left 由 xterm 控制，用 margin 拉回最左邊，第一行再縮排到原本的位置
      view.classList.add("wrapped");
      view.style.marginLeft = `${-left}px`;
      view.style.width = `${screen.clientWidth}px`;
      view.style.textIndent = `${left}px`;
    }

    const origin = view.getBoundingClientRect();
    /** 第 index 個字的左右緣與所在行（相對於組字區） */
    const charAt = (index: number) => {
      const range = document.createRange();
      range.setStart(text, index);
      range.setEnd(text, index + 1);
      const rect = range.getBoundingClientRect();
      return {
        left: rect.left - origin.left,
        right: rect.right - origin.left,
        row: Math.floor((rect.top + rect.height / 2 - origin.top) / cellHeight),
      };
    };
    const offset = caretOffset(textarea.selectionStart, start, text.length);
    const char = charAt(Math.max(offset - 1, 0));
    const x = offset === 0 ? char.left : char.right;
    caret.style.left = `${x}px`;
    caret.style.top = `${char.row * cellHeight}px`;
    caret.style.height = `${cellHeight}px`;
    caret.style.backgroundColor = term.options.theme?.cursor ?? "currentColor";
    if (!wrapped) return;

    // 選字窗跟著輸入框走，所以縮成 1px 放在游標的位置
    textarea.style.maxWidth = "1px";
    textarea.style.marginLeft = `${Math.min(x, screen.clientWidth - 1) - left}px`;
    textarea.style.marginTop = `${char.row * cellHeight}px`;
    // 換行後超出底部就整個畫面往上移，字才不會被切掉
    const bottom =
      (Number.parseFloat(view.style.top) || 0) + (charAt(text.length - 1).row + 1) * cellHeight;
    const hidden = bottom - screen.clientHeight;
    if (hidden > 0) screen.style.transform = `translateY(${-hidden}px)`;
  };
  const onStart = () => {
    composing = true;
    // 和 xterm 一樣，組字從輸入框現有內容的尾端開始
    start = textarea.value.length;
  };
  const onUpdate = () => {
    // 先排好版，瀏覽器才不會為了露出輸入框的游標而捲動畫面
    draw();
    // 事件發生時輸入框的內容與游標還沒更新，等這一輪處理完再畫一次游標
    window.setTimeout(draw, 0);
  };
  const onEnd = () => {
    composing = false;
    view.replaceChildren();
    resetLayout();
  };

  textarea.addEventListener("compositionstart", onStart);
  textarea.addEventListener("compositionupdate", onUpdate);
  textarea.addEventListener("compositionend", onEnd);
  // 只移動游標、文字沒變時不一定有 compositionupdate
  document.addEventListener("selectionchange", draw);
  return () => {
    textarea.removeEventListener("compositionstart", onStart);
    textarea.removeEventListener("compositionupdate", onUpdate);
    textarea.removeEventListener("compositionend", onEnd);
    document.removeEventListener("selectionchange", draw);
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
