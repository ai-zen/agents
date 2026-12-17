/**
 * 崩溃现场这一模块的插件入口（`TRD.md` §6.1 / §9 最后一行）。
 *
 * 模块表上这一格写着「提供：—、路由组：—、自带：订阅 `agent.failed`，写现场并推通知」，所以这一颗
 * 只有一个口：`app.on("agent.failed", …)`。它不 `provide`（没有 `app.crash` 这种服务）、不注册路由 ——
 * 装不装它只差一件事：出错之后盘上有没有那份可以复盘的现场。
 *
 * 两件事的分工与旧版一样（`reference/agents/packages/host/src/modules/agent/crash-dump.ts` 与
 * `crash-notice.ts`）：
 *
 * - 现场（`CrashDump.ts`）：那一刻这一段的消息数组与那条错误，写到 `<数据根>/v2/logs/crash/` 下；
 * - 通知：界面上告诉用户那份文件在哪。只写盘的话，客户端收不到宿主日志 ——「磁盘上有一份能复盘的
 *   东西」这件事就没有人知道。
 *
 * 次序是先落盘、再推通知：反过来，推出去的那一条会指着一个可能不存在的路径。落盘失败照实说在
 * stderr 上（今天还没有 `app.log`，`AppDeps` 里那一格没落地），并且不推那条「文件在 X」的通知 ——
 * 那一句在那一刻是假的。
 *
 * 三件不做：不重试（端点坏了会让同一句话连撞十几次，每次各落一份新的，重试只会更多）、不接管失败
 * （错误照旧留在那条消息上，这一颗只观察）、不记跨会话的账（通知挂在会话名下，会话没了就什么都不做）。
 */
import { join } from "node:path";

import type { AgentNS } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import type { AppEvent } from "../../app/events.js";
import { describe, textOf } from "../../app/document.js";
import { writeCrashDump, type CrashErrorCells } from "./CrashDump.js";

export type { CrashDumpInput, CrashErrorCells } from "./CrashDump.js";

/**
 * 转储那条通知的码。客户端按它做条件判断（例如把这条挪到输入框上方），文案改几次这一格不动。
 * 与旧版同一个字面量（`reference/.../crash-notice.ts:6`）：认这个码的客户端在别的进程里跑着。
 */
export const CRASH_DUMP_NOTICE_CODE = "crash_dump";

/** 现场落在这一代目录下的哪一处：`<数据根>/v2/logs/crash/`，一份现场一个文件 */
const CRASH_DIR = join("logs", "crash");

export const crash: Plugin = {
  id: "crash",
  install(app: App): void {
    app.on("agent.failed", (event) => {
      const sessionId = textOf(event.sessionId);
      if (sessionId === undefined) return;
      // 会话已经没了：那一段不在了，没有现场可写，通知也没有可挂的行
      const live = app.sessions.get(sessionId);
      if (live === undefined) return;
      /*
       * 不等它：这一条订阅跑在内核的派发栈上，写盘不该拖着那一轮收尾。
       * 消息数组按活物那一份取（那是真身）：失败的那一条就在它上面，身上挂着同一个错误实例 ——
       * 总线上的载荷只有标量几格，正文与栈从这一份取（`§6.4` 的载荷要能 `JSON.stringify`）。
       * 装配没成的那一段没有消息可取（`get` 交回的那句 promise 会拒绝）：这一次现场就写不成，
       * 那件事已经由装配那一处自己报过了，这里不再说第二遍。
       */
      void live.then(
        (session) => captured(app, sessionId, session.agent.messages, event),
        () => undefined,
      );
    });
  },
};

/**
 * 一份现场写下去、再说它写到了哪。两条失败各自照实说 —— 这条路跑在一个 promise 的 then 上，
 * 没有人接得住异常，它也不该把进程带走。
 */
async function captured(
  app: App,
  sessionId: string,
  messages: readonly AgentNS.Message[],
  event: AppEvent,
): Promise<void> {
  const dir = join(app.paths.generationDir, CRASH_DIR);
  let file: string;
  try {
    file = await writeCrashDump(
      {
        dir,
        sessionId,
        messages,
        error: liveErrorOf(messages, event) ?? errorCellsOf(event),
      },
      app.clock,
    );
  } catch (cause) {
    // 落盘没成：这一句是这件事唯一的出口。不推那条「文件在 X」的通知 ——
    // 那条在此时此刻指着一个不存在的文件，比不说更坏
    app.log.error(`Cannot write the crash dump of session "${sessionId}" under "${dir}": ${describe(cause)}`);
    return;
  }
  announce(app, sessionId, file);
}

/**
 * 出错那一刻告诉用户：现场在哪。
 *
 * 一段会话只留一条：端点坏了会让同一句话连撞十几次，每次各落一份文件。逐次推的话通知栏被同一个
 * 意思刷满，而保留策略只留最近几份，先推出去的那几条还会指向已经被删掉的文件。所以新的一份落盘
 * 之后先把这段会话上一条同码的摘掉、再推这一条：界面上永远只有一条，而它指的那个文件还在。
 *
 * 别的码的通知（撞线、交接、起名失败）与这份现场无关，一条都不动。
 */
function announce(app: App, sessionId: string, file: string): void {
  try {
    // 写盘那几毫秒里这一段可能已经被删掉了：那一段不在了，也就没有要告知的人
    const current = app.sessions.row(sessionId);
    if (current === undefined) return;

    for (const previous of app.notices.list(sessionId)) {
      if (previous.code !== CRASH_DUMP_NOTICE_CODE) continue;
      app.notices.clearOne(previous.id);
    }

    // 按**这一段会话所属那个项目**的语言说（`TRD.md` §18.3）：这里手上已经有那一行
    const t = app.translator.at({ workspaceId: current.workspaceId });
    app.notices.push({
      level: "warning",
      code: CRASH_DUMP_NOTICE_CODE,
      sessionId,
      // 永久留到用户自己清：路径是事后才用得到的，几秒就消失的一条等于没给
      durationMs: null,
      message: t("这一段出错了，现场写在了 {path}：里面是出错那一刻的消息与那一条错误。", {
        path: file,
      }),
    });
  } catch (cause) {
    // 通知写不进库（库写失败、那一段刚好被删）：同样只记一行，别把这一条 promise 的结局改成异常
    app.log.error(`Cannot report the crash dump "${file}" of session "${sessionId}": ${describe(cause)}`);
  }
}

/**
 * 总线载荷里那三格错误信息。码只在 `AgentError` 上有（内核那一格是「错在哪一段」），别的错误落
 * `null`；原文原样带上，它是这条事实里唯一能读的东西。
 */
function errorCellsOf(event: AppEvent): CrashErrorCells {
  const code = event.code;
  const reason = event.reason;
  return {
    code: typeof code === "string" ? code : null,
    message: textOf(reason) ?? null,
    messageId: textOf(event.messageId) ?? null,
  };
}

/**
 * 出错那一条消息身上的错误实例（有就取它）：栈与原因链只活在实例上，总线那几格是标量。
 *
 * 按 `messageId` 找那一条；那一格里没有 `error` 就不硬凑 —— 交回 `undefined`，由总线那几格顶上。
 */
function liveErrorOf(
  messages: readonly AgentNS.Message[],
  event: AppEvent,
): Error | undefined {
  const messageId = textOf(event.messageId);
  if (messageId === undefined) return undefined;
  const found = messages.find((message) => message.id === messageId)?.error;
  return found instanceof Error ? found : undefined;
}
