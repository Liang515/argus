import { describe, expect, it } from "vitest";
import {
  type ActivityEvent,
  type ActivityState,
  applyActivity,
  closeActivityTurn,
  EMPTY_ACTIVITY,
} from "./activity";
import {
  COLLISION_WINDOW_MS,
  findCollisions,
  normalizePath,
  relativeCollisionPath,
} from "./collision";

const run = (events: [number, ActivityEvent][]): ActivityState =>
  events.reduce((s, [at, e]) => applyActivity(s, e, at), EMPTY_ACTIVITY);

const edit = (path: string, ok = true): ActivityEvent => ({
  k: "done",
  verb: "edit",
  target: path.split("/").pop() ?? path,
  ok,
  path,
});

const NOW = 10 * COLLISION_WINDOW_MS;

describe("findCollisions", () => {
  it("兩個分頁都改了同一個檔案就互相提醒", () => {
    const result = findCollisions(
      {
        a: run([[NOW - 1000, edit("/p/src/App.tsx")]]),
        b: run([[NOW - 500, edit("/p/src/App.tsx")]]),
      },
      NOW,
    );
    expect(result).toEqual({
      a: [{ path: "/p/src/App.tsx", others: ["b"] }],
      b: [{ path: "/p/src/App.tsx", others: ["a"] }],
    });
  });

  it("改不同檔案、或只有一個分頁改過，不提醒", () => {
    expect(
      findCollisions(
        {
          a: run([[NOW, edit("/p/a.ts")]]),
          b: run([[NOW, edit("/p/b.ts")]]),
          c: run([[NOW, { k: "done", verb: "read", target: "a.ts", ok: true, path: "/p/a.ts" }]]),
        },
        NOW,
      ),
    ).toEqual({});
  });

  it("不同 worktree 的同名檔案路徑不同，不算撞檔", () => {
    expect(
      findCollisions(
        {
          a: run([[NOW, edit("/p/src/App.tsx")]]),
          b: run([[NOW, edit("/p-wt1/src/App.tsx")]]),
        },
        NOW,
      ),
    ).toEqual({});
  });

  it("超過時間窗的修改不算，所以警示會自動熄", () => {
    const old = NOW - COLLISION_WINDOW_MS - 1;
    expect(
      findCollisions({ a: run([[old, edit("/p/a.ts")]]), b: run([[NOW, edit("/p/a.ts")]]) }, NOW),
    ).toEqual({});
  });

  it("失敗的修改不算", () => {
    expect(
      findCollisions(
        { a: run([[NOW, edit("/p/a.ts", false)]]), b: run([[NOW, edit("/p/a.ts")]]) },
        NOW,
      ),
    ).toEqual({});
  });

  it("寫入也算，三個分頁時列出其他兩個", () => {
    const write: ActivityEvent = {
      k: "start",
      verb: "write",
      target: "a.ts",
      path: "/p/a.ts",
    };
    const result = findCollisions(
      {
        a: run([[NOW, edit("/p/a.ts")]]),
        b: run([[NOW, write]]),
        c: run([[NOW, edit("/p/a.ts")]]),
      },
      NOW,
    );
    expect(result.b).toEqual([{ path: "/p/a.ts", others: ["a", "c"] }]);
  });

  it("另一邊已經結束才改同一個檔（先後接力），不算撞檔", () => {
    const a = run([
      [NOW - 60_000, { k: "prompt", text: "改 integration.rs" }],
      [NOW - 50_000, edit("/p/src/integration.rs")],
      [NOW - 40_000, { k: "stop" }],
    ]);
    const b = run([
      [NOW - 10_000, { k: "prompt", text: "接手改 integration.rs" }],
      [NOW - 5_000, edit("/p/src/integration.rs")],
    ]);
    expect(findCollisions({ a, b }, NOW)).toEqual({});
  });

  it("另一邊雖沒送 stop 但透過 closeActivityTurn 結束了，之後改同一個檔也不算撞檔", () => {
    const a = closeActivityTurn(
      run([
        [NOW - 60_000, { k: "prompt", text: "改檔" }],
        [NOW - 50_000, edit("/p/a.ts")],
      ]),
      NOW - 40_000,
    );
    const b = run([
      [NOW - 10_000, { k: "prompt", text: "接手改檔" }],
      [NOW - 5_000, edit("/p/a.ts")],
    ]);
    expect(findCollisions({ a, b }, NOW)).toEqual({});
  });

  it("兩邊工作區間真的重疊時改同一個檔，即使事後都結束仍保留提醒直到超時", () => {
    const a = run([
      [NOW - 60_000, { k: "prompt", text: "任務 A" }],
      [NOW - 50_000, edit("/p/a.ts")],
      [NOW - 20_000, { k: "stop" }],
    ]);
    const b = run([
      [NOW - 30_000, { k: "prompt", text: "任務 B" }],
      [NOW - 15_000, edit("/p/a.ts")],
      [NOW - 10_000, { k: "stop" }],
    ]);
    expect(findCollisions({ a, b }, NOW)).toEqual({
      a: [{ path: "/p/a.ts", others: ["b"] }],
      b: [{ path: "/p/a.ts", others: ["a"] }],
    });
  });

  it("三個分頁都改過同一個檔時，只提醒工作區間有重疊的那幾個", () => {
    const a = run([
      [NOW - 90_000, { k: "prompt", text: "早先做完" }],
      [NOW - 80_000, edit("/p/a.ts")],
      [NOW - 70_000, { k: "stop" }],
    ]);
    const b = run([
      [NOW - 30_000, { k: "prompt", text: "同時跑 B" }],
      [NOW - 20_000, edit("/p/a.ts")],
    ]);
    const c = run([
      [NOW - 25_000, { k: "prompt", text: "同時跑 C" }],
      [NOW - 10_000, edit("/p/a.ts")],
    ]);
    expect(findCollisions({ a, b, c }, NOW)).toEqual({
      b: [{ path: "/p/a.ts", others: ["c"] }],
      c: [{ path: "/p/a.ts", others: ["b"] }],
    });
  });

  it("Windows 路徑不分大小寫與斜線方向", () => {
    expect(normalizePath("C:\\Repo\\Src\\App.tsx")).toBe("c:/repo/src/app.tsx");
    expect(normalizePath("/Users/x/App.tsx")).toBe("/Users/x/App.tsx");
    const result = findCollisions(
      {
        a: run([[NOW, edit("C:\\Repo\\a.ts")]]),
        b: run([[NOW, edit("c:/repo/A.ts")]]),
      },
      NOW,
    );
    expect(Object.keys(result).sort()).toEqual(["a", "b"]);
  });

  it("去掉專案前綴時相容 Windows 反斜線與大小寫", () => {
    expect(relativeCollisionPath("/Users/x/repo/src/App.tsx", "/Users/x/repo")).toBe("src/App.tsx");
    expect(relativeCollisionPath("/Users/x/repo/src/App.tsx", "/Users/x/repo/")).toBe(
      "src/App.tsx",
    );
    expect(relativeCollisionPath("C:\\Repo\\src\\App.tsx", "C:\\Repo")).toBe("src\\App.tsx");
    expect(relativeCollisionPath("c:/repo/Src/App.tsx", "C:\\Repo\\")).toBe("Src/App.tsx");
    expect(relativeCollisionPath("C:\\Repo2\\a.ts", "C:\\Repo")).toBe("C:\\Repo2\\a.ts");
  });
});
