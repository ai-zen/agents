/**
 * 会话中途工具变了：**已发出去的那一份不变**，变化用一条追加的消息说。
 *
 * 判词是 `prd/00-frame.md` 硬规矩 9 ／ `TRD.md` §1.3（历史不可篡改）：请求里 `tools` 那一格与会话
 * 头那几条同命运 —— 这一段开始那一刻定下、此后逐字节不变。改它等于让前缀从那一格起全部作废
 *（`TRD.md` §7：前缀缓存赖以成立的前提），而模型本来可以从一条新消息里知道变了什么。
 *
 * 两份状态（`SessionTools`，落在存储那一组的 `sessionTools` 上、不放在会话行上）：
 * - `sent`：**冻结份** —— 会话开头那一刻装配出来的那一份，此后每一趟请求照发；
 * - `told`：**已告知份** —— 模型已经被说过的最新一份（游标）。比 `told` 多的那几把、定义变了的那几把、
 *   没了的那几把，就是该在那条消息里说的那几项。
 *
 * 两层写法是仓主 2026-12-17 定的：外层的 `tools` 说「这是哪一样」，`sent` / `told` 说「哪一份」。
 * 若哪一天它们被拆成两个单独字段，必须写全名 `sentTools` / `toldTools` —— 单独的 `sent` / `told`
 * 只有动词感，不许当字段名。
 *
 * 不分族（同一套机制对所有模型）：那一格照实记着代价 —— 不发清单外名字的那几家（DeepSeek / Zhipu /
 * OpenAI）上，reload 之后的**新**工具要等下一次新会话才调得到。要收这一格只有一条路：把新工具塞进
 * `tools` 那一格，而那就是本文件要避免的事。
 *
 * 这里不做什么：不判「什么时候该比」（那一处在 `Sessions`：唤醒与重装各一次）；不落库（写的是调用方）；
 * 不知道是哪个模型 —— 那一格是工具定义本身，与端点的能力位无关。
 */
import { z } from "zod";

import { AgentNS, Message } from "@ai-zen/agents-core";
import type { Tool, ToolDeclaration } from "@ai-zen/agents-core";

/** 那条消息的来源标签：界面与「谁说的话」那一判都按它认「这是宿主说的，不是谁说的话」 */
export const TOOLS_CHANGED_SOURCE_LABEL = "工具变更";

/**
 * 一条工具声明的形状：核心里那三格（`ToolDeclaration`）落成 JSON 的那一份。
 *
 * `parameters` 收 `z.record(z.string(), z.unknown())`：那是一段 JSON Schema，内核从来不解释它的形状
 *（`core/src/Tool.ts` 那三格），在这里看重它就是把模型那一侧的事搬进存储。
 */
const toolDeclarationSchema = z.object({
  name: z.string(),
  description: z.string(),
  parameters: z.record(z.string(), z.unknown()),
});

/**
 * 一段会话那一格的两份（`sent` 冻结份 / `told` 已告知份）。
 *
 * 两个名字都是工具声明本身，不是摘要或指纹：判据是「这一份定义逐字节一样吗」，而摘要要另选算法、
 * 撞了也没有第二处能说清是哪一把变了；差额还要原样交回模型（`added` / `replaced` 都要全量定义）。
 */
export const sessionToolsSchema = z.object({
  sent: z.array(toolDeclarationSchema),
  told: z.array(toolDeclarationSchema),
});

export type SessionTools = z.infer<typeof sessionToolsSchema>;

/** 会话装配出来的那几把 → 能存、能比的那一份（只有声明三格，`call` 不在里面） */
export function toolsRecordOf(tools: readonly Tool[]): ToolDeclaration[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));
}

/** 一份差额：该在那条消息里说的三项，没变的一个字都不说 */
export interface ToolsDiff {
  /** 新增的（全量定义，按 live 的次序） */
  readonly added: readonly ToolDeclaration[];
  /** 同名而定义变了的（给全量新定义，按 live 的次序） */
  readonly replaced: readonly ToolDeclaration[];
  /** 没了的（只给名字，按 told 的次序） */
  readonly removed: readonly string[];
}

/**
 * 两份定义的差。三项都空就是「没变」（`undefined`）—— 判据是**逐字节**：同名而描述或参数 schema 变了
 * 也算变了，模型手里的那一份照着旧 schema 填的参数就会不对。
 *
 * 认名不认位置：两份工具表的次序没有意义（模型按名字点），所以 `told` 里排在前面、live 里排到后面
 * 不算变化；反过来只看名字集合与同名那一份的定义，于是同一次变化不会被说成「删了又加」。
 */
export function diffTools(
  told: readonly ToolDeclaration[],
  live: readonly ToolDeclaration[],
): ToolsDiff | undefined {
  const toldByName = new Map(told.map((tool) => [tool.name, tool]));
  const liveByName = new Map(live.map((tool) => [tool.name, tool]));
  const added = live.filter((tool) => !toldByName.has(tool.name));
  const replaced = live.filter((tool) => {
    const before = toldByName.get(tool.name);
    return before !== undefined && JSON.stringify(before) !== JSON.stringify(tool);
  });
  const removed = told.filter((tool) => !liveByName.has(tool.name)).map((tool) => tool.name);
  if (added.length === 0 && replaced.length === 0 && removed.length === 0) return undefined;
  return { added, replaced, removed };
}

/**
 * 那条消息：`role: "user"`，不是 `system`。
 *
 * 这一格由探针定死（`.ai-zen/pm-reports/unknown-tool-probe.md`）：messages 面 `formatMessages` 会把
 * 所有 `role: "system"` **抬到顶层 `system` 字符串里** —— 中途追加一条 system 就等于改了头部，前缀从
 * 第 0 字节起作废，那正是这一整笔要避免的事。`user` 才留在原位。
 *
 * `hidden: true`：不画给用户看，但照常进上下文（内核 `visibleMessages()` 只按状态与 `omit` 筛，不按
 * 它）；`source: { kind: "system", label: "工具变更" }` 说的是「这不是谁说的话」——`source.kind ===
 * "user"` 是「用户说的话」的唯一判据（`core/src/AgentNS.ts` 的 `Message.source`）。
 *
 * 正文是一句英文说明 + 一段**紧凑** JSON，只列变化：常态几百字符一条，每次请求都带上它；
 * 不做「每条带全量」（那要 ~9 KB，而那一格 `sent` 已经在了）。
 *
 * 授权那句跟着这条消息走、不进系统提示（系统提示已经落进历史冻住，动它就是改历史），但**不指望它**
 * 生效：`qwen3.8-max` 在 chat 面上把中途 `user` 里的授权驳回过「那是 user message，不是 system」
 * （探针读数）。真正靠得住的那一句写进了出厂定义的那条 `system`（`factory/index.ts`），所以只对
 * 新建的会话有效 —— 老会话没有它，也不该有。
 */
export function toolsChangedMessage(diff: ToolsDiff): AgentNS.Message {
  const payload = JSON.stringify({
    added: diff.added,
    replaced: diff.replaced,
    removed: diff.removed,
  });
  return new Message({
    role: AgentNS.Role.User,
    content: [
      "Tools changed. The tools field of this request is stale on purpose: it stays as it was when this session started.",
      'You may call any name listed in "added" or "replaced" directly, even though it is not in that field.',
      payload,
    ].join("\n"),
    // 与头部那几条同一个「出生即终版」：它不经过内核那几支流式状态，缺了状态就不进请求体
    status: AgentNS.MessageStatus.Completed,
    hidden: true,
    source: { kind: "system", label: TOOLS_CHANGED_SOURCE_LABEL },
  });
}
