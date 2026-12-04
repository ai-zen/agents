/**
 * 出错那一刻说给用户听的那一句（`CrashNotice`）。
 *
 * 钉住四件事：
 *
 * 1. 现场写下去之后推一条会内通知：带 `sessionId`、档位是警告、`code` 是一个稳定的键，文案里
 *    拿得出那份 JSON 的绝对路径 —— 只有路径能被复制出来直接打开，这一条才算说清了「东西在哪」；
 * 2. 一段会话只留一条：端点坏了会让同一句话连撞十几次，各落一份文件；新的一份落盘之后上一条
 *    要摘掉，否则通知栏被同一个意思刷满，而保留策略只留最近几份，早的那几条还会指向已经删掉的文件；
 * 3. 别的码的通知一条都不动：护栏、交接、起名失败与这份现场无关；
 * 4. 会话行不在了、通知推不出去，都只是不推 —— 这一拍已经在出错，说不上话不能再拽一次。
 *
 * 台架照 `guard-notice.test.ts`：真内存库、真 `NoticeService`，断言的那条通知因此是宿主真的推出去
 * 的那一条，而不是这个用例自己造出来的。
 */

import { describe, expect, it } from "vitest";

import { createBus } from "../../infra/bus.js";
import { openDatabase } from "../../infra/db.js";
import type { HostEvent } from "../events.js";
import { createTranslator } from "../i18n/index.js";
import { NoticeService } from "../notice/service.js";
import { noticeTable } from "../notice/table.js";
import { sessionTable } from "../session/table.js";
import { workspaceTable } from "../workspace/table.js";
import { CRASH_DUMP_NOTICE_CODE, CrashNotice } from "./crash-notice.js";

const SESSION = "s-1";

function setup() {
  const db = openDatabase(":memory:");
  workspaceTable(db).put({ id: "ws-1", name: "项目一", cwd: "/tmp/ws-1", createdAt: 1 });
  sessionTable(db).put({
    id: SESSION,
    workspaceId: "ws-1",
    name: "一段会话",
    nameSource: "default",
    pinned: false,
    agentId: "agent-1",
    modelId: "model-1",
    thinkingLevel: null,
    autoHandoff: false,
    lineage: null,
    handoffThreshold: null,
    guardThreshold: null,
    createdAt: 1,
    updatedAt: 1,
  });

  const events = createBus<HostEvent>();
  /** 这一条路上通知只走「推出去」这一半：宿主日志那一路另有它的用例 */
  const log = { info: () => {}, warn: () => {}, error: () => {} };
  const notices = new NoticeService({ notices: noticeTable(db), events, log });
  /** 推给客户端的每一条事实：通知也是从这里出去的一条 */
  const pushed: HostEvent[] = [];
  events.subscribe((event) => pushed.push(event));

  const errors: Array<{ error: unknown; what: string }> = [];
  const crashNotice = new CrashNotice({
    notices,
    t: createTranslator(() => "zh"),
    sessionExists: (sessionId) => sessionId === SESSION,
    onError: (error, what) => errors.push({ error, what }),
  });

  return { crashNotice, notices, pushed, errors };
}

/** 库里那几条通知里的一条：`message` 是产生那一刻渲染好的成品句子 */
function only(notices: NoticeService, sessionId = SESSION) {
  const list = notices.listBySession(sessionId);
  expect(list).toHaveLength(1);
  return list[0]!;
}

describe("CrashNotice", () => {
  it("路径说给用户：会话内一条警告，文案里是那个文件的绝对路径", () => {
    const { crashNotice, notices, pushed } = setup();

    crashNotice.announce(SESSION, "/data/logs/crash/s-1-1700000000000.json");

    const notice = only(notices);
    expect(notice).toMatchObject({
      level: "warning",
      code: CRASH_DUMP_NOTICE_CODE,
      sessionId: SESSION,
      // 永久留到用户自己清：路径是事后才用得到的
      durationMs: null,
    });
    expect(notice.message).toContain("/data/logs/crash/s-1-1700000000000.json");
    expect(pushed).toEqual([{ type: "notice", notice }]);
  });

  it("同一段会话再落一份：上一条换成新的，别的码的通知一条都不动", () => {
    const { crashNotice, notices, pushed } = setup();
    // 同一段会话上另一件事的通知（护栏撞线那一类）：它不该被这次替换带走
    notices.push({
      level: "warning",
      code: "guard_blocked",
      sessionId: SESSION,
      durationMs: null,
      message: "这一次请求没有发出去",
    });
    const first = only(notices);
    expect(first.code).toBe("guard_blocked");

    crashNotice.announce(SESSION, "/data/logs/crash/s-1-1.json");
    crashNotice.announce(SESSION, "/data/logs/crash/s-1-2.json");

    const left = notices.listBySession(SESSION);
    // 一条护栏 + 一条转储：转储那条只剩最新的一份
    expect(left.map((notice) => notice.code).sort()).toEqual(["crash_dump", "guard_blocked"]);
    const crash = left.find((notice) => notice.code === CRASH_DUMP_NOTICE_CODE)!;
    expect(crash.message).toContain("/data/logs/crash/s-1-2.json");
    expect(crash.message).not.toContain("/data/logs/crash/s-1-1.json");
    // 摘掉上一条这件事也推给了客户端：只推新的一条，界面就还留着旧的
    expect(pushed.some((event) => event.type === "notice.cleared")).toBe(true);
  });

  it("会话行在这一拍之前被删掉：不推，也不报错", () => {
    const { crashNotice, pushed, errors } = setup();

    crashNotice.announce("no-such-session", "/data/logs/crash/x.json");

    expect(pushed).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("通知推不出去：走 `onError` 报一句，不抛", () => {
    const errors: Array<{ error: unknown; what: string }> = [];
    const crashNotice = new CrashNotice({
      notices: {
        listBySession: () => [],
        clearOne: () => undefined,
        push: () => {
          throw new Error("库写不进去");
        },
      } as unknown as NoticeService,
      t: createTranslator(() => "zh"),
      sessionExists: () => true,
      onError: (error, what) => errors.push({ error, what }),
    });

    crashNotice.announce(SESSION, "/data/logs/crash/s-1-1.json");

    expect(errors).toHaveLength(1);
    expect(errors[0]?.what).toBe("crash-notice");
    expect(String(errors[0]?.error)).toContain("库写不进去");
  });
});
