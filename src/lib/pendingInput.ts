/**
 * 新分頁的 shell 剛啟動時還在載入 .zshrc／profile，PTY 還開著 kernel echo。
 * 太早寫入指令會被原樣印在 prompt 前面、zsh 還會補一個反白 `%` 再重印一次。
 * 等 shell 印出可見文字（prompt）並安靜一小段時間後，才把排隊中的指令送出。
 */
export interface PendingCommand {
  text: string;
  submit: boolean;
  /** 真的寫進終端機後呼叫；shell 已結束或啟動失敗而沒送出時不會呼叫 */
  onSent?: () => void;
}

/** 收到可見輸出後等待多久沒有後續輸出，才視為 prompt 已印完並進入行編輯器。 */
export const SHELL_SETTLE_MS = 120;
/** 少數沒有 prompt 的 shell 的保底等待時間，避免排隊指令永遠不送出。 */
export const SHELL_FALLBACK_MS = 3000;

export class ShellReadyQueue {
  private ready = false;
  private spawned = false;
  private pending: PendingCommand | null = null;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly onFlush: (cmd: PendingCommand) => void,
    private readonly settleMs = SHELL_SETTLE_MS,
    private readonly fallbackMs = SHELL_FALLBACK_MS,
  ) {}

  get isReady(): boolean {
    return this.ready;
  }

  /** 排隊等待 shell 就緒；若已經就緒就立刻送出。 */
  enqueue(cmd: PendingCommand) {
    if (this.ready && this.spawned) {
      this.onFlush(cmd);
      return;
    }
    this.pending = cmd;
    if (this.spawned) this.armFallback();
  }

  /** PTY 建立完成後呼叫：若有指令在等，啟動保底計時避免無輸出的 shell 永遠卡住。 */
  markSpawned() {
    this.spawned = true;
    if (this.ready) {
      this.flushPending();
      return;
    }
    if (this.pending) this.armFallback();
  }

  /** 收到終端機輸出（已去掉 ANSI 控制碼）：有可見文字才開始或重設安靜計時。 */
  noteOutput(plainText: string) {
    if (this.ready || plainText.trim().length === 0) return;
    if (this.settleTimer !== null) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      this.becomeReady();
    }, this.settleMs);
  }

  /** shell 結束、啟動失敗或分頁關閉時重置，清掉計時器與未送出的指令。 */
  reset() {
    this.ready = false;
    this.spawned = false;
    this.pending = null;
    this.clearTimers();
  }

  private armFallback() {
    if (this.fallbackTimer !== null) return;
    this.fallbackTimer = setTimeout(() => {
      this.fallbackTimer = null;
      this.becomeReady();
    }, this.fallbackMs);
  }

  private becomeReady() {
    if (this.ready) return;
    this.ready = true;
    this.clearTimers();
    if (this.spawned) this.flushPending();
  }

  private flushPending() {
    if (!this.pending) return;
    const cmd = this.pending;
    this.pending = null;
    this.onFlush(cmd);
  }

  private clearTimers() {
    if (this.settleTimer !== null) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
    if (this.fallbackTimer !== null) {
      clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
  }
}
