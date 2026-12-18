/**
 * 这一段历史的头部那几条：定义里的提示词（`agents/<id>.json` 的 `messages`）落进库的那一处。
 *
 * **落库是这一条的全部要点**（仓主 2026-12-17 的判词：必须严格以历史为准，不得篡改任何已发出去的
 * 历史 —— 篡改历史就是破掉前缀缓存、让用户为同一段上下文重复付钱）。在此之前头部不属于这一段的历史
 * 而属于「那份定义文件这一刻的内容」：造执行体那一刻现读一次、铺在记忆最前面，于是改一条定义就把
 * 正开着的那一段的头部换掉了。现在头部在 `Sessions.create` 那一刻逐条写进 `messages` 表，此后唤醒、
 * 重启、重开这一段都照那段历史装回来（`Session.restoreHistory`），定义再改也一个字动不到它。
 *
 * 次序（谁在谁前面）：**模板在前、用户级记忆那一条在后**（两处在 `Sessions.create` 里前后脚写）。
 *
 * 那一格来源标签有两个用处，缺一条都不行：
 * - 「这一条是宿主代这条助手的定义说的，不是谁说的话」（`core/src/AgentNS.ts` 的 `source` 那一段
 *   对注入消息的要求）；
 * - 换手（`handoff/Swap.commitSwap`）按它认得出头部那几条 —— 那几条要留在原会话里，不能被当成旧
 *   记忆搬去存档会话。
 *
 * 这里不做什么：不判断这条定义该不该用（那在 `Sessions.agentOf` / 装配那几处）；不写库（写库的是调用
 * 方：`Sessions.create` 一次、`commitSwap` 换手时一次）。
 */
import { AgentNS, Message } from "@ai-zen/agents-core";

import type { Log } from "../../app/ports.js";

/** 头部那几条的来源标签：界面与换手都按它认「这是定义里的提示词」 */
export const PROMPT_SOURCE_LABEL = "助手定义";

/**
 * 把定义里那几条折成能进库的消息：一条一份 `Message`（补上 id 与 `createdAt`，其余原样搬），来源标
 * `{ kind: "system", label: PROMPT_SOURCE_LABEL }`。
 *
 * 定义文档里那几条是手写的 JSON（`definition/fields.ts` 的 `messagesOf` 只认它是不是数组），里面没有
 * id、没有时刻，也不保证有 `role`。没有 `role` 的那一条进不了库（`Message` 的构造当场抛），而建一段
 * 会话不该因为定义里多写了半条坏消息就建不出来 —— 跳过它并记一句（与发现那几处「坏文件跳过并记一句」
 * 同一个口径）。
 *
 * 不设 `hidden`：那几格管的是「画不画给人看」（`store` 的搜索也按它筛），而这几条在落库之前就一直
 * 在 `session.history` 里、照原本的样子交出去（`session/procedures.ts` 的 `historyOf` 一条不筛）。
 */
export function promptMessages(value: unknown, log: Log): AgentNS.Message[] {
  if (!Array.isArray(value)) return [];
  const messages: AgentNS.Message[] = [];
  for (const raw of value) {
    const message = promptMessage(raw, log);
    if (message !== undefined) messages.push(message);
  }
  return messages;
}

/**
 * 一条：原样搬进 `Message`，来源换成 `{ kind: "system", label: PROMPT_SOURCE_LABEL }`。
 *
 * `status: completed`：那一格缺着的那一条不进请求体（内核 `visibleMessages()` 只放行「写完了」与
 * 「没有这一格」两档），而定义里写的那几条从来没有过这一格 —— 补上它，这一段发出去的请求体与它们
 * 铺在记忆里时是同一份。
 */
function promptMessage(raw: unknown, log: Log): AgentNS.Message | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    log.warn("Cannot read a message of the agent definition: it is not an object; skipped");
    return undefined;
  }
  const document = raw as Record<string, unknown>;
  const role = document["role"];
  if (
    role !== "system" &&
    role !== "user" &&
    role !== "assistant" &&
    role !== "tool" &&
    role !== "function"
  ) {
    log.warn(
      `Cannot read a message of the agent definition: its role is ${JSON.stringify(role)}; skipped`,
    );
    return undefined;
  }
  return new Message({
    ...(document as unknown as Partial<AgentNS.Message>),
    role: role as AgentNS.Role,
    status: AgentNS.MessageStatus.Completed,
    source: { kind: "system", label: PROMPT_SOURCE_LABEL },
  });
}

/**
 * 头部那一条的又一份：同样的正文与角色，**新的 id、新的时刻**（换手那一刻写给存档会话的那一份）。
 *
 * 为什么得另写一份而不是把那几行改挂过去：一行只归一段会话。而两段都要有头部 —— 原会话那一段接着
 * 往下聊，存档那一份也是普通会话（能打开、能接着聊）；少一边，那一边就是一段没有系统提示词的会话。
 *
 * 正文一个字不改：头部在换手前后是同一段字（仓主 2026-12-17：不得篡改已发出去的历史）。
 */
export function promptCopyOf(row: AgentNS.Message): AgentNS.Message {
  return new Message({
    role: row.role,
    content: row.content,
    name: row.name,
    hidden: row.hidden,
    omit: row.omit,
    status: row.status ?? AgentNS.MessageStatus.Completed,
    source: { kind: "system", label: PROMPT_SOURCE_LABEL },
  });
}

/**
 * 这一条是不是头部那几条（按来源标签认）。
 *
 * 只认标签不认位置：换手那一刻记忆里可能还压着交接那一回合留下的几条（换手那一档它们没落库），按位置
 * 数会把它们一起当成头部。
 */
export function isPromptRow(row: { readonly source?: AgentNS.MessageSource }): boolean {
  return row.source?.kind === "system" && row.source.label === PROMPT_SOURCE_LABEL;
}

/**
 * 一段历史的开头连着几条是头部那几条。
 *
 * 读取方只有换手那一处（它从这一条往后换）：头部是这一段历史的开头，中间不断开 —— 断开了就说明记忆
 * 与库里那一份已经分家，那时候按前缀数不如就按数到的这一条算。
 */
export function promptHeadCountOf(
  messages: readonly { readonly source?: AgentNS.MessageSource }[],
): number {
  let count = 0;
  while (count < messages.length && isPromptRow(messages[count]!)) count += 1;
  return count;
}
