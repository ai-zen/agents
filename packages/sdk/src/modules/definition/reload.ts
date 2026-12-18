/**
 * 一条定义改完之后那一次重装：用着它的**活着的那几段**会话各自拆了按新定义重装一遍，
 * 重装之前在那一段名下说清代价，重装之后把这件事广播出去。
 *
 * 为什么非得重装：这一次唤醒装进执行体的那两样都按定义算出来、造出来那一刻就定死了 —— 工具清单按
 * 定义那四维权限装配（`assemblyRequest`）、模型过定义的 `modelId` 解析；而它们不在可变字段里（能就地
 * 换的只有模型与档位）。`Definitions.write()` 只让「下一次唤醒」拿到新定义；一段已经开着的会话不动它，
 * 用户改的权限在那一段身上一个字都不生效。
 *
 * **提示词不在这条路上换**（仓主 2026-12-17：必须严格以历史为准，不得篡改任何已发出去的历史）：
 * 那几条是这一段历史开头那几格（建会话那一刻就落库了，`Sessions.create`），重装只是照库把它装回来
 * —— 重装前后逐字节相同，改提示词只影响此后新开的会话。只为了换提示词去重装，就是破掉前缀缓存、
 * 让用户为同一段上下文重复付钱。
 *
 * 旧版同一件事分在两处：`reference/agents/packages/host/src/modules/agent/reload.ts:63-80` 的
 * `reloadDefinition`（逐段杀、再唤醒），由 `modules/api/agentDefinition.ts:110-121` 的
 * `reload(deps, agentId)` 在 `create` / `update` / `reset` 写完定义之后各叫一次。旧版另有一个
 * `ReloadWindow`：它防的是「杀那一下报出的 `inboxCleared` 让观察者把库里那几行排队删掉」；本仓的
 * 那几行由 `Sessions.restart` 自己写回账上，不需要那个窗口。
 *
 * 代价要说在前面（账 2.21）：一次重装必定中断在途的那一轮 ——「正在写的内容会断」是给用户看的代价，
 * 不是这里的缺陷。这里能做的只有一件事：在那一段会话的名下推一条通知，说清它要重装、断的是什么、
 * 什么不会丢。通知是唯一留得住的那条路（它落库，客户端连不上的时候也还在）。
 */
import type { App } from "../../app/App.js";
import type { Translator } from "../translator/index.js";
import { describe, textOf } from "../../app/document.js";

/**
 * 这一段重装要用到的那几格：会话（拆与造）、通知（说代价）、事件（说事实）、定义（取名字写句子）、
 * 日志（逐段接住的那一句），以及文案那一格（那句代价怎么说）。
 */
export type ReloadDeps = Pick<
  App,
  "sessions" | "notices" | "events" | "definitions" | "log" | "translator"
>;

/**
 * 通知上那一格码：文案怎么改这一格都不动（客户端按它做条件判断、日志按它分类）。
 * 命名与撞线那一条同一个口径（`guard_blocked`，见 `plugins/guard/Guard.ts:17`）。
 */
export const DEFINITION_RELOADED_NOTICE_CODE = "definition_reloaded";

/**
 * 一个定义改过之后，把用着它的那几段活着的会话重装一遍，交回被重装的会话 id。
 *
 * 名单只含**活着的**那几段：没有活物的会话下一次唤醒照库装，而那时 `Definitions.write()` 已经把
 * 目录重读过一遍，它拿到的就是新定义 —— 这一段不在名单里，也不该被叫醒（叫醒是显式动作，
 * `wake()` 会把一段用户关掉的会话连人带队列拉回来）。
 *
 * 「一段一条通知」与「只对真的要重装的那几段推」是同一条：没唤醒的那一段没有断掉的东西，
 * 对它说「你会被重装」是假的。
 *
 * 一段装不起来不连累其余几段：逐段接住、记一句（那是宿主日志），交回的名单只含装成了的。
 * 这与旧版逐段 `try/catch` + `onError` 同一条；差别是本仓没有 `onError` 这一格，写 stderr 是
 * 宿主的日志出口（`Session.windowCwd` 那几处也是这么写的）。
 */
export async function reloadDefinition(app: ReloadDeps, agentId: string): Promise<string[]> {
  const reloaded: string[] = [];
  const document = app.definitions.document(agentId);

  for (const row of app.sessions.list()) {
    if (row.agentId !== agentId) continue;
    // 没有活物的那一段跳过：`get` 交回的是活物表里那一条（没唤醒就是 undefined）
    if (app.sessions.get(row.id) === undefined) continue;

    try {
      // 代价先说：这句话要在拆之前落库、推上那一段的流 —— 拆完那一条流就收尾了。
      // 句子按**那一段所属那个项目**的语言说（`TRD.md` §18.3）：同一次改定义可能同时叫醒两个项目
      // 里的会话，而它们可以各自说各自那一门语言
      app.notices.push({
        level: "warning",
        code: DEFINITION_RELOADED_NOTICE_CODE,
        sessionId: row.id,
        // 留到用户自己清：与撞线那一档同一条（`plugins/guard/Guard.ts:57-64`），它说的是这一次重装，
        // 用户读到之后自己知道该收起
        durationMs: null,
        message: reloadNoticeText(document, app.translator.at({ workspaceId: row.workspaceId })),
      });
      const restarted = await app.sessions.restart(row.id);
      if (restarted !== undefined) reloaded.push(row.id);
    } catch (cause) {
      app.log.warn(
        `Cannot reload the definition "${agentId}" for session "${row.id}": ${describe(cause)}`,
      );
    }
  }

  announce(app, agentId, reloaded);
  return reloaded;
}

/**
 * 这一件事报出去：`definitions.changed` 这个名字在 `events.ts` 里早就有，此前没有订阅者、也没有
 * 发出方 —— 定义改过（并且用着它的那几段换过执行体）就是它说的那件事实。
 *
 * 载荷三格：改的是哪一条、重装了几段、具体是哪几段（客户端要按会话刷新自己的视图）。
 *
 * 自己接住异常：`Events.emit` 没有异常隔离（`events.ts:51-55` 只有一路 `forEach`），一个订阅者抛错
 * 会一路穿到这台调用栈上 —— 那时定义已经写好了、重装也已经做完了，把这一次改定义报成失败是最坏的
 * 一种说法。订阅者是观察者，它出事不该改已发生的事实。
 */
function announce(app: ReloadDeps, agentId: string, reloaded: readonly string[]): void {
  try {
    app.events.emit({
      name: "definitions.changed",
      agentId,
      reloaded: reloaded.length,
      sessionIds: [...reloaded],
    });
  } catch (cause) {
    app.log.warn(`A subscriber of "definitions.changed" threw: ${describe(cause)}`);
  }
}

/**
 * 给用户看的那一句：断的是什么（正在跑的那一轮）、不丢的是什么（排着队的那几句）。
 * 只说到这两件事 —— 用户此刻要判断的是「我这一改，手上这一段会不会坏」，不是重装的实现。
 *
 * 定义的名字念得出来就念出来：一次改定义可能同时动到好几段会话，句子要说明白是哪一条。
 * 念不出来（只有 id、或者在删掉之后）就退回「这条助手定义」，那也够用。
 *
 * 两档各是一整句字面量（词典的键就是那一句原文）：拼成「{名字} + 共同的半句」的话，
 * 两种语言里的语序不一定跟得上，而键也会变成半句。
 */
function reloadNoticeText(document: Record<string, unknown> | undefined, t: Translator): string {
  const name = document === undefined ? undefined : textOf(document.name);
  if (name === undefined || name === "") {
    return t(
      "这条助手定义改过了，这一段会话会按新定义重装：正在跑的那一轮会中断，排着队的那几句话还在，重装完接着跑。新的提示词只对之后新开的会话生效，这一段的提示词不变。",
    );
  }
  return t(
    "助手定义「{name}」改过了，这一段会话会按新定义重装：正在跑的那一轮会中断，排着队的那几句话还在，重装完接着跑。新的提示词只对之后新开的会话生效，这一段的提示词不变。",
    { name },
  );
}
