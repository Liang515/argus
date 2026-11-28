import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type PendingCommand,
  SHELL_FALLBACK_MS,
  SHELL_SETTLE_MS,
  ShellReadyQueue,
} from "./pendingInput";

describe("ShellReadyQueue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("等 shell 印出可見 prompt 並安靜一段時間後才送出排隊指令", () => {
    const flushed: PendingCommand[] = [];
    const queue = new ShellReadyQueue((cmd) => flushed.push(cmd));

    queue.enqueue({ text: "curl -fsSL example | bash", submit: false });
    queue.markSpawned();
    expect(flushed).toEqual([]);

    // 純空白／去完 ANSI 變空的初始化序列不該提早觸發
    queue.noteOutput("   \r\n");
    vi.advanceTimersByTime(SHELL_SETTLE_MS * 2);
    expect(flushed).toEqual([]);

    // 分兩批印出 prompt：第二批會重設計時
    queue.noteOutput("%");
    vi.advanceTimersByTime(SHELL_SETTLE_MS - 20);
    queue.noteOutput("user@mac ~ % ");
    vi.advanceTimersByTime(SHELL_SETTLE_MS - 20);
    expect(flushed).toEqual([]);

    vi.advanceTimersByTime(20);
    expect(flushed).toEqual([{ text: "curl -fsSL example | bash", submit: false }]);
    expect(queue.isReady).toBe(true);

    // 就緒後再排隊會立刻送出
    queue.enqueue({ text: "agy", submit: true });
    expect(flushed).toHaveLength(2);
    expect(flushed[1]).toEqual({ text: "agy", submit: true });
  });

  it("輸出先於 pty_spawn 回傳就安靜下來時，會在 markSpawned 後立刻補送", () => {
    const flushed: PendingCommand[] = [];
    const queue = new ShellReadyQueue((cmd) => flushed.push(cmd));

    queue.enqueue({ text: "claude", submit: true });
    queue.noteOutput("user@mac ~ % ");
    vi.advanceTimersByTime(SHELL_SETTLE_MS);
    expect(flushed).toEqual([]);

    queue.markSpawned();
    expect(flushed).toEqual([{ text: "claude", submit: true }]);
  });

  it("shell 沒有任何可見輸出時，超過保底時間仍會送出", () => {
    const flushed: PendingCommand[] = [];
    const queue = new ShellReadyQueue((cmd) => flushed.push(cmd));

    queue.enqueue({ text: "claude", submit: true });
    queue.markSpawned();
    vi.advanceTimersByTime(SHELL_FALLBACK_MS - 1);
    expect(flushed).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(flushed).toEqual([{ text: "claude", submit: true }]);
  });

  it("reset 會清掉計時器與待送指令，不留殘影", () => {
    const flushed: PendingCommand[] = [];
    const queue = new ShellReadyQueue((cmd) => flushed.push(cmd));

    queue.enqueue({ text: "claude", submit: true });
    queue.markSpawned();
    queue.noteOutput("user@mac ~ % ");
    queue.reset();

    vi.advanceTimersByTime(SHELL_FALLBACK_MS);
    expect(flushed).toEqual([]);
    expect(queue.isReady).toBe(false);
  });
});
