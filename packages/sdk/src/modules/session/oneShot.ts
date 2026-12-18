/**
 * 一次性会话：`runtime.agent.runOnce` —— 一个目录、一句话，跑完把这一次跑出来的消息交回去。
 *
 * 它不在 `session.` 下面，因为这条路上**不建任何会话行**：一次性调用要的只是一个目录去装配。
 * 走真会话（`session.create` + `session.wake` + `session.push`）的话，每敲一次命令行库里就多一段
 * 会话、项目里多一条工作区行，而一次性会话跑完就散，那些行没有谁会去删（`session.delete` 是用户
 * 手上的动作，不是这条路收尾的一部分），库只增不减。所以入参是 `cwd`，不是 `workspaceId`：认项目
 * 的话项目行必须先在，于是每敲一次就多一条项目行 —— 会话行是没了，垃圾还在，而项目「只走显式
 * 添加」（`workspace.ensure`）。这条路一行都不建，项目行也不建。
 * 旧版同一处：`reference/agents/packages/host/src/modules/api/agentRunOnce.ts:14-43`。
 *
 * 四步与次序：
 * 1. `cwd` 归一化一次（`resolve(cwd)`，与 `Workspaces.ensure` 同一个口径）—— 装配按目录一份，同一个
 *    目录两种写法会装出两份工具与两条 MCP 连接。不校验目录存不存在：真正用到它的那一步自然失败；
 * 2. 模型与参数：`resolveModel`（三级解析唯一那一处）。一次性会话没有会话行，所以三级里第一级
 *    （行上的覆盖）这一次不存在，只可能落在定义上绑的那台或全局兜底上；
 * 3. 装配：这个目录先发现一遍（`Source.discover`，按目录一份、重复调用是空转），再 `assemble` 一次
 *    （形态 `"one-shot"`，那一支摘掉的名字在 `workspace/Assembly.ts` 的 `EXCLUDED` 里）。工具照常给它
 *    —— 它跑的是真工具，不落库只是不建会话行；
 * 4. 造一次性执行体（`lifetime: "one-shot"`），把这条定义的 `messages` 当初始记忆铺进去（旧版由
 *    `createAgent` 铺同一份，`runtime/createAgent.ts:186-193`；那一条定义在开跑前现读一遍，见
 *    `Definitions.refresh`），装两颗钩子（硬线、素材出网），然后
 *    交给内核的 `Agent.runOnce`：`start()` → 投递 → 等到闲 → `stop()`。跑完这一台就终结，不留活物、
 *    不进任何登记表 —— 它从来不在 `Sessions.live` 里，所以 `session.list` 与订阅都不认识它。
 *
 * 出参就是内核 `runOnce` 交回的那个数组（活对象原样，不拷贝、不重排）：调用方要的是「这一次跑出来
 * 的那几条」。它与旧版同形（`z.object({ messages: ... })`，`agentRunOnce.ts:64`）。
 */
import { resolve } from "node:path";

import { Agent, type AgentNS, type AgentHooks } from "@ai-zen/agents-core";
import { z } from "zod";

import { borrowedSchema, procedure, type HandlersOf } from "../../link/Procedures.js";
import type { App } from "../../app/App.js";
import { assetTransportHooks } from "../asset/transport.js";
import type { AgentDefinitionRead } from "../definition/Definitions.js";
import { resolveModel } from "../models/resolveModel.js";
import { describe } from "../../app/document.js";
import { hardLineOf } from "../../plugins/guard/hardLine.js";
import { HostError } from "../../link/hostError.js";
import { assemble } from "../workspace/Assembly.js";

/**
 * 一条过程：`runtime.agent.runOnce`。名字照旧版（客户端走的是 wire 名字：`client.api.runOnce(...)`）。
 *
 * 入参与旧版逐格同形（`agentRunOnce.ts:55-66`）：
 * - `cwd` 必填，是这次调用要在哪个目录上装配（归一化一次，不校验是否存在）；
 * - `agentId` 必填：模型与四维权限都从这一条定义上读，没有它就无从说起；
 * - `content` 一句话或一组内容段（多模态），与 `session.push` 那一格同一个 union；
 * - `messageId` 可选：客户端给这一句的 id，不给就由内核自己生成一个。
 *
 * 没有 `modelId`：旧版这一格是 `null`（`agentRunOnce.ts:79`，一次性会话没有行，也就没有比定义更近的
 * 那一级），不是「有但没传」。
 */
export const oneShotProcedures = {
  "runtime.agent.runOnce": procedure({
    kind: "mutation",
    input: z.object({
      cwd: z.string().min(1),
      agentId: z.string().min(1),
      content: z.union([z.string(), z.array(borrowedSchema<AgentNS.MessageContentSection>())]),
      messageId: z.string().optional(),
    }),
    /**
     * 出参一格：这一次跑出来的那几条消息。段的形状不在这里重抄一遍 —— 判据归内核的
     * `AgentNS.Message`，这里借 `borrowedSchema` 原样放行（与 `session.push` 的 `content` 同一条理）。
     */
    output: z.object({ messages: z.array(borrowedSchema<AgentNS.Message>()) }),
  }),
} as const;

/** 这一次调用要什么。`signal` 见 {@link runOneShot} 的注释 */
export interface OneShotRequest {
  readonly cwd: string;
  readonly agentId: string;
  readonly content: AgentNS.MessageContent;
  readonly messageId?: string;
  /** 调用方断了就中止这一次：一次性会话的寿命就在这条调用栈里 */
  readonly signal?: AbortSignal;
}

export function oneShotHandlers(app: App): HandlersOf<typeof oneShotProcedures> {
  return {
    // 现场里那一格信号是这条路上唯一的「停下来」来路：客户端断开、或者自己取消了这一次调用
    "runtime.agent.runOnce": async (input, ctx) =>
      runOneShot(app, { ...input, ...(ctx.signal === undefined ? {} : { signal: ctx.signal }) }),
  } satisfies HandlersOf<typeof oneShotProcedures>;
}

/**
 * 跑一次一次性会话。
 *
 * `request.signal` 这一格是「客户端断开 / 显式取消」的通道：它原样交给内核 `Agent.runOnce` 的第二个
 * 参数，内核在那里做的是中止在途、关门、终结，然后把已经跑出来的那部分交回来。旧版由 tRPC 的
 * `ctx.signal` 递进来同一个东西（`agentRunOnce.ts:126-134`）。
 */
export async function runOneShot(
  app: App,
  request: OneShotRequest,
): Promise<{ messages: AgentNS.Message[] }> {
  // 项目行一次都不查：这条路不建行，没有行可查，也不该因为「这个目录还没有项目」而拒绝跑
  const cwd = resolve(request.cwd);

  /*
   * 开跑之前现读指名的那一条（`Definitions.refresh`）：定义表是启动读一次建起来的，手改盘上那一份
   * 不会自己进来。旧版这条路同样是现读 —— `createAgent(scope, input.agentId, ...)` 里那次
   * `definitions.get()`，`modules/config/agents.ts:64-68` 就是一次 `readFile`；上一笔只把它留在
   * 「宿主启动那一刻那一份」上，于是 `ai "…"` 拿到的提示词可能是一份已经改过的文件的旧样子。
   * 只读这一条：整目录重读会把「此刻正被编辑、读不出来」的**别的**定义一并从表里抽走。
   */
  const read = readOrThrow(request.agentId, await app.definitions.refresh(request.agentId));
  const definition = read.definition;

  // 模型与参数：三级解析只有 `resolveModel` 一处实现。一次性会话没有会话行，第一级（行上的覆盖）
  // 这一次不给 —— 不是「给了 null」，是这条路没有那一格
  // 设置按**这个目录那一层**合成（`TRD.md` §18）：这条路不建项目行，读的是 `<cwd>/.ai-zen/settings.json`
  const settings = await app.settings.forCwd(cwd);
  const resolved = resolveModel(app, { agentId: request.agentId, settings });

  // 装配按目录一份，而装配要的候选由各来源发现之后才有：先让它们把这个目录认一遍
  await discoverSources(app, cwd);
  const assembly = assemble(app, {
    cwd,
    model: resolved.model.declaration,
    // 定义上那四维权限：一次性会话不比一段会话宽松，它只是没有会话行
    permissions: definition.permissions,
    shape: "one-shot",
  });

  // 中断策略三项与一段会话同一个读数（`Session` 的构造里也是这一处）：配置写着保留，这一台就把
  // 被中断的那半截留在记忆里 —— 它跑完就散，那半截只在这一次的返回值里
  const strategies = settings.interruptStrategies();
  const agent = new Agent({
    model: resolved.model,
    params: resolved.params,
    /*
     * 模板：这条定义里的 `messages`，铺在这一次投进去的那句话之前。
     *
     * 旧版这条路走的是 `createAgent(scope, input.agentId, { lifetime: "one-shot" })`
     *（`reference/agents/packages/host/src/modules/api/agentRunOnce.ts:112-118`），而模板就是
     * `createAgent` 铺的（`runtime/createAgent.ts:186-193`）—— 于是 `ai "…"` 那一次调用发的第一条
     * 请求里也有这条定义的提示词。本仓这条路自己造执行体（不走 `Session`），不在这里补，出厂那条
     * 助手的提示词就只在一段会话里有、在一条命令行里没有。
     *
     * 交回来的这一份已经是拷贝（`Definitions.refresh` 拷的是那几条），`AgentContext` 此后往这个数组
     * 里推历史也长不到定义文档上去。
     */
    messages: read.messages,
    // 装配交回来的是一份只读名单，执行体手里那一份归它自己
    tools: [...assembly.tools],
    lifetime: "one-shot",
    // 工具拿到的 `cwd` 就是这一个：`ToolCallContext.cwd` 由内核现读执行体这一格
    cwd,
    // 没有 `sessionId`：它不属于任何一段会话，工具里那一格因此是空的
    abortedMessageStrategy: strategies.message,
    abortedToolRoundStrategy: strategies.toolRound,
    abortedToolRoundReason: strategies.toolRoundReason,
  });

  // 钩子必须排在 `runOnce` 之前：装晚了的代价不是「晚一点生效」—— 第一批取走可能已经发生，
  // 这一次就有一段活在「钩子还没装」的状态里跑完了
  // 防护线那一格是模块认领的扩展（`TRD.md` §4.2）：认领它的那一颗装上了，这一条定义才有那个数；
  // 没装就没有那一格（`undefined`），也就没有这条线 —— 不拿一个核心不知道来路的数糊上
  const guardLine = definition.guardThreshold;
  if (guardLine !== undefined) {
    // 这一句按**这个目录**那一层的语言说（`TRD.md` §18.3）：这条路读设置的地方用的是同一层
    agent.use(hardLineOf(guardLine, app.translator.at({ cwd })));
  }
  agent.use(assetTransportHooks(app));

  const messages = await agent.runOnce(
    {
      content: request.content,
      // 高：这一段只有这一个触发方，取高取低在这一条路上行为相同（队列是空的），但口径统一 ——
      // 内部投给模型看的话一律 high
      priority: "high",
      source: { kind: "user" },
      ...(request.messageId === undefined ? {} : { messageId: request.messageId }),
    },
    request.signal === undefined ? undefined : { signal: request.signal },
  );

  return { messages };
}

/**
 * 这条路上指名的那条定义。`read` 是开跑前现读回来的那一份（`Definitions.refresh`），`undefined`
 * 就是入参里那个 id 指不到东西 —— `not-found`（旧版同一处：`agentRunOnce.ts:110-120`）。没有定义就
 * 没有模型、没有权限、也没有装配能用的那一份名单。
 */
function readOrThrow(agentId: string, read: AgentDefinitionRead | undefined): AgentDefinitionRead {
  if (read === undefined) {
    throw new HostError(
      "not-found",
      "agent-missing",
      `一次性会话跑不起来：这份数据根上没有 id 为「${agentId}」的助手定义`,
      { entity: "agent", agentId },
    );
  }
  return read;
}

/**
 * 让每个来源把这个目录发现一遍（连服务器、读目录都在这一步）。
 *
 * 与 `Workspace.discover` 同一件事、同一条次序，只是这里没有项目行可以挂在活物上：一次性会话不建
 * 行，装配又必须在发现之后。一个来源抛错时只跳过它（理由同那一处：坏掉的往往是一个可选来源，
 * 其余来源照常装配），下一个来源接着来。
 */
async function discoverSources(app: App, cwd: string): Promise<void> {
  for (const source of app.sources.list()) {
    try {
      await source.discover(cwd);
    } catch (cause) {
      app.log.warn(`Source "${source.id}" failed to discover "${cwd}": ${describe(cause)}; skipped`);
    }
  }
}
