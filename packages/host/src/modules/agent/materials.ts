import type { AgentNS } from "@ai-zen/agents-core";
import {
  AssetTransportPlugin,
  AutoMigratePlugin,
  ContextGuardPlugin,
  McpElicitationPlugin,
  SubAgentGuardInstallerPlugin,
  resolveModel,
  resolveModelParams,
  type AgentDefinition,
  type AgentPlugin,
  type ModelDefinition,
  type ResolvedModel,
  type ToolEnvDeps,
  type WakeMaterials,
} from "@ai-zen/agents-sdk";
import type { ChatParams, ReasoningLevel } from "@ai-zen/agents-core";
import type { TokenThresholds } from "@ai-zen/agents-sdk";

import type { AgentDefinitionService } from "../config/agents.js";
import type { GeneralConfig } from "../config/general.js";
import type { HandoffService } from "../handoff/service.js";
import type { Translator } from "../i18n/index.js";
import type { NoticeService } from "../notice/service.js";
import type { FormRegistry } from "../form/registry.js";
import type { messageTable } from "../session/messages.js";
import type { SessionService } from "../session/service.js";
import type { SessionRecord } from "../session/types.js";
import type { WorkspaceService } from "../workspace/service.js";
import { GuardNoticePlugin } from "./guard-notice.js";
import type { inboxTable } from "./inbox.js";

export interface MaterialsDeps {
  /** 项目行：`cwd` 从它上面取（Scope 按目录一份） */
  readonly workspaces: WorkspaceService;
  /** AgentDefinition：装哪一个、它绑的模型是三级解析的第二级 */
  readonly definitions: AgentDefinitionService;
  /** 现读的配置：`defaultModel`、模型表、思考档位表都在它上面 */
  readonly config: GeneralConfig;
  /** 历史（含 `hidden`）与排队区：这段会话此刻的全部材料 */
  readonly messages: ReturnType<typeof messageTable>;
  readonly inbox: ReturnType<typeof inboxTable>;
  /** 阈值与自动交接开关在越线那一刻从会话行现读：那两格改了不重建 Agent */
  readonly sessions: SessionService;
  /** 自动交接发起的那一趟：它与手动交接共用交接态、取消口与落库 */
  readonly handoff: HandoffService;
  /** 撞硬线时那条会话内通知：拒的那一刻由护栏那一颗插件推出去 */
  readonly notices: NoticeService;
  /** 用户可见的句子在产生处渲染好（通知里存的是成品句子） */
  readonly t: Translator;
  /** 插件钩子里失败的去处（宿主日志）：那里没有人接得住异常 */
  readonly onError: (error: unknown, what: string) => void;
  /**
   * 出网/Asset 端口。与 `openScope` 里交给 `Scope` 的是同一个对象（在装配根造一次）：
   * 附件传输插件靠它读 Asset 字节，工具那一侧也读同一份 —— 两边各拼一个 `readAsset` 的话，
   * 「Asset 怎么取」就成了两份得同时改的实现。
   */
  readonly assetPort: ToolEnvDeps;
  /** 表单登记表：MCP elicitation 要把服务器发来的表变成这一段的表单 */
  readonly forms: FormRegistry;
}

/**
 * 把一段会话装起来需要的材料从库里读出来，交给运行时 —— `wake(身份, 材料)` 的另一半。
 *
 * 这一份是宿主在这条路上唯一的活：历史与排队区只在这里认得出自己的表，三级模型解析只有 SDK 的
 * `resolveModel` 一处实现，项目行与 AgentDefinition 是宿主的财产。装起来（造容器、造 Agent、登记、开跑）
 * 全是运行时的事，宿主一个字节都不碰。
 *
 * 这里不做状态归一，也不写回库。 上个进程没写完的那几条（`pending` / `writing`）由运行时
 * `wake` 在自己的内存里归成 `aborted`（它拿到的是一份拷贝，改它不动库），归一之后由运行时补报
 * 一条 `messageChanged` —— 装载那一刻的「读一遍、修一遍、写回一遍」按约定不做了，状态归一是
 * 运行时与内核的事，宿主那份唯一的观察者照旧只听事实写库。归一之后被内核在循环开头丢掉的那几条
 * 走 `messageRemoved`，同一个观察者删库。
 *
 * `messageFinished` 管的不是这一步（它管的是流式收尾、中断、工具定型那几处）；装载归一送过来的是
 * `messageChanged`，报的是「变了」而不是「新增」。剩下的一格代价照实写：`keep` 策略下内核把归成
 * `aborted` 的那几条改回 `completed` 是另一拍，它落在装载之后、同一条消息又只定稿一次，
 * 那一次改动写不回库。
 */
export async function materialsFor(
  deps: MaterialsDeps,
  session: SessionRecord,
): Promise<WakeMaterials> {
  // 连 `hidden` 的一起取：那些消息只是不给人看，模型照样得看到。
  const history = deps.messages.listBySession(session.id);

  const workspace = deps.workspaces.get(session.workspaceId);
  if (workspace === undefined) {
    throw new Error(
      `Cannot assemble session "${session.id}": workspace "${session.workspaceId}" does not exist`,
    );
  }

  // 生效模型与请求参数（含档位补丁）只有 `modelAndParamsFor` 一处实现 —— 换模型、换档位那两个
  // procedure 也调它，否则「哪一份参数发给哪个模型」就会在三条路上各写一遍。
  //
  // 删 AgentDefinition 不看还有几段会话在用它，所以这段会话的 AgentDefinition 可能已经不在了。SDK 那一层只会抛出一句
  // 英文的 `Agent "x" not found`，它带不上 `not_found` 这个码；`modelAndParamsFor` 里那次
  // `definitions.get` 缺了就是一条客户端认得出的失败。
  const { resolved, model, params: modelParams } = await modelAndParamsFor(deps, session);

  // 自动交接的阈值与上下文阈值都长在这个模型的配置上。缺了它 `createAgent` 也会拒掉同一件事，
  // 只是那一句话带不上是哪一段会话缺模型。
  if (model === undefined) {
    throw new Error(
      `Cannot assemble session "${session.id}": model "${resolved?.modelId}" is not in the config`,
    );
  }

  const definition = await deps.definitions.get(session.agentId);
  if (definition === undefined) {
    throw new Error(
      `Cannot assemble session "${session.id}": agent "${session.agentId}" is not found`,
    );
  }
  const thresholdValues = definition.tokenThresholds;

  // 排队区：已经从库里放回队列的那几条，先在表里删掉。一条 InboxEntry 落过地没有，判据是它那条消息在
  // 不在历史里 —— 判据只有读得到历史的地方成立，所以这件事留在这里，`wake` 那一侧只负责把
  // 剩下的放回队列（它拿得到同一份历史，会再滤一遍）。
  const landed = new Set(history.map((message) => message.id));
  const consumed: string[] = [];
  const waiting: AgentNS.InboxEntryWithContent[] = [];
  for (const entry of deps.inbox.listBySession(session.id)) {
    if (entry.messageId !== undefined && landed.has(entry.messageId))
      consumed.push(entry.messageId);
    else waiting.push(entry);
  }

  deps.inbox.deleteMany(consumed);

  return {
    cwd: workspace.cwd,
    agentId: session.agentId,
    // 把解析出来的生效模型显式递下去，而不是让 `createAgent` 再按三级链算一遍：SDK 那一层
    // 「参数不跨级混合」—— `modelParams` 只在模型来自会话行时才被用上，模型来自 AgentDefinition 或全局
    // 兜底时整份会被忽略。而上面那份参数已经是按 `resolveModelParams` 判好、档位补丁叠好的
    // 成品，必须让 SDK 原样用它；不显式说明生效模型，用户只改档位、没换过模型（最常见的那一种）
    // 就一点都不生效。解析本身仍然只有 `resolveModel` 一处实现。
    modelId: resolved?.modelId,
    modelParams,
    lineage: session.lineage,
    history,
    waiting,
    plugins: hostPlugins(deps, session, model, thresholdValues),
  };
}

/**
 * 这一条路上要装的那几颗插件。只留这一处实现：装配一段会话（{@link materialsFor}）与
 * 跑一次性会话（宿主的 `session.transient`）从这里取，两边各写一遍迟早会在「新加一颗护栏只在
 * 一边装上」这种地方表现出来，而那种缺口不报错。
 *
 * `session` 给 `null` 就是一次性会话那一路：它没有会话行，于是
 * - 不装 `AutoMigratePlugin`：自动交接的阈值与开关都长在会话行上，而这个 Agent 跑完就散，
 *   没有「下一代」可交接；
 * - 其余照装 —— 它仍是一个 Agent：撞硬线一样要拒（{@link ContextGuardPlugin}）、它的 subagent
 *   一样要罩（{@link SubAgentGuardInstallerPlugin}）、带 Asset 的消息一样要在出网前重建
 *   （{@link AssetTransportPlugin}）。
 *
 * 阈值用的是取值函数而不是装配时算好的数：两条阈值改了不重建 Agent，装一次就等于把
 * 用户之后改的数字钉死在装配那一刻。两颗插件
 * 拿到的是同一个对象 —— 主 Agent 与 subagent 必须同源，各算一份就会在「改完阈值之后主 Agent
 * 按新的、subagent 按旧的」上分成两份。没有会话行时它读到的就是生效模型上那一条（没有行可改）。
 */
export function hostPlugins(
  deps: MaterialsDeps,
  session: SessionRecord | null,
  model: ModelDefinition,
  /**
   * 两条阈值线（`AgentDefinition.tokenThresholds`）。
   *
   * 它是装配那一刻的快照，而每一处会改到它的写入口都会重建这一段会话（`agentDefinition.update`
   * → `reloadDefinition` → `materialsFor`），所以快照不会停在旧值上。
   *
   * 会话行上的 `handoffThreshold` / `guardThreshold` 仍然优先：那是一段会话自己的临时覆盖，
   * 由会话那一侧现读（见下面的取值器）。
   */
  thresholds: TokenThresholds,
): AgentPlugin[] {
  /**
   * 生效模型当下那一条（每次现读配置）。
   *
   * 为什么不能直接用装配时传进来那个 `model` 对象：它是那一刻的快照。用户改阈值走的是
   * `config.models.update`（或 `/config` 里那一屏），改完不重建 Agent（「改完当场生效」）——
   * 于是快照里的阈值会一直停在旧值：撞了硬线、把阈值调高、再发一句，
   * 护栏仍旧按旧阈值拒，而拒的那条通知又因为「同一对数字」被去重吞掉 —— 用户看到的就是
   * 「撞线之后调了阈值，再发什么也不动了」。
   *
   * 配置里那一条没了（被删）就退回快照：删模型本身有别的收尾（默认项改指、会话换模型），
   * 这里只负责「还在的时候读到的是新的」。
   */
  const liveModel = (): ModelDefinition =>
    deps.config.read().models.find((item) => item.id === model.id) ?? model;

  /**
   * 硬线阈值：会话行上的 `guardThreshold` 优先，否则 Agent 定义上的那一条。
   *
   * 阈值是 agent 的策略（`AgentDefinition.tokenThresholds`），不是模型的：同一个模型可以被两条
   * 不同画法的会话共用。一次性会话没有行，所以它这一格永远是定义上那一条。
   */
  const guardThreshold = {
    get guardTokens(): number {
      const fromSession = session === null ? undefined : deps.sessions.get(session.id);
      return fromSession?.guardThreshold ?? thresholds.guard;
    },
  };

  const plugins: AgentPlugin[] = [];

  if (session !== null) {
    // MCP elicitation 的表单通道：那条服务器在工具调用中途问过来的表，要挂在这一段会话下
    // （表单是按会话列的），而 MCP 客户端是按工作目录共享的 —— 「哪段会话」只能由这里交出去。
    //
    // 不给内容做任何二次加工：宿主那张表与 spec 的 `requestedSchema` 是同一个形状，三态也是同一套。
    plugins.push(
      new McpElicitationPlugin({
        sessionId: session.id,
        ask: async (request) => {
          const asked = deps.forms.askAwaitable({
            sessionId: session.id,
            message: request.message,
            requestedSchema: request.requestedSchema as unknown as Parameters<
              typeof deps.forms.askAwaitable
            >[0]["requestedSchema"],
          }).answer;
          const answer = await asked;
          // 没人答它了（那一段没了）：回 `undefined`，SDK 那边按 `cancel` 交回服务器
          // （「没做决定」；`decline` 只留给用户在面板上按 `[拒绝]`）
          if (answer === undefined) return undefined;
          if (answer.action !== "accept") return { action: answer.action };
          return {
            action: "accept",
            content: answer.content as Record<string, string | number | boolean | string[]>,
          };
        },
      }),
    );
    // 自动交接：装在这一段上，越线之后由插件自己发起。阈值与开关两格是取值函数而不是装配时
    // 算好的数 —— 改阈值、改开关都不重建 Agent，装一次就等于把用户之后的选择
    // 钉死在装配那一刻。
    plugins.push(
      new AutoMigratePlugin({
        service: deps.handoff.automatic(session),
        // 与硬线同一个口径：既然画在 agent 上，那就不随模型换而变
        get handoffTokens(): number {
          return deps.sessions.get(session.id)?.handoffThreshold ?? thresholds.handoff;
        },
        resolveMode: () => deps.handoff.automaticMode(session.id),
        // 开关只在这两拍开：关开关那一半在 SDK 的 `HandoffGuardPlugin`，开开关只有宿主知道什么时候该开
        // （记忆换完了 / 这一趟没成）。取消不走这里 —— 回滚之后就该停在那一段
        onMigrated: () => deps.handoff.finish(session.id),
        onFailed: ({ error }) => deps.handoff.finish(session.id, { error }),
      }),
    );
  }

  plugins.push(
    // 硬线：越线就拒这一次请求（不发、不兜底），交接那一次也不让路。装在这一段上，阈值取值
    // 函数与上面那条同一个口径。
    //
    // 一段会话上那一颗同时负责把「这一次请求没有发出去」说给用户听（`GuardNoticePlugin`）。
    // 一次性会话没有会话行，也就没有可挂通知的那一段，撞线只说给这次调用的调用方 —— 它拿到的
    // 就是那句拒绝理由
    session === null
      ? new ContextGuardPlugin(guardThreshold)
      : new GuardNoticePlugin(
          {
            sessionId: session.id,
            notices: deps.notices,
            t: deps.t,
            // 会话行可能在这之前被删掉：通知挂在它名下，行没了会撞外键
            sessionExists: () => deps.sessions.get(session.id) !== undefined,
            onError: deps.onError,
          },
          guardThreshold,
        ),
    // 硬线要罩住 subagent 与孙级：委派边界上把同一颗护栏装到它们身上，阈值与主 Agent 同源
    new SubAgentGuardInstallerPlugin(guardThreshold),
    // 发出去之前把带 `__asset_id` 的段按当下生效的模型与端点重建：内容在库里只有一份（原样
    // 落库），出网那一份每次现造。端口就是 `Scope` 那一份 —— Asset 库是宿主的财产，SDK 只认
    // `readAsset` 这一个函数。
    new AssetTransportPlugin({ config: () => deps.config.read(), deps: deps.assetPort }),
  );

  return plugins;
}

/**
 * 算「这一段会话用哪个模型、带哪一份参数」要的那两样：配置给模型表与档位表，AgentDefinition 给三级
 * 解析的第二级与「模型来自定义」那一级的基础参数。
 *
 * 只要这两格而不是整个 `MaterialsDeps`：换模型、换档位那两个 procedure 手上没有项目行、
 * 排队区与交接服务，它们也不该为了读一次定义去凑齐一套。
 */
export interface ModelAndParamsDeps {
  readonly definitions: AgentDefinitionService;
  readonly config: GeneralConfig;
}

/**
 * 算「用哪个模型、带哪一份参数」要读的那几格。
 *
 * 一段会话（`SessionRecord`）本身就是这一份：`agentId` 是定义，`modelId` / `thinkingLevel` 是两级
 * 覆盖。一次性会话没有行，所以宿主给的是「三格都没有覆盖」的那一份（`modelId: null`、
 * `thinkingLevel: null`），模型就从 AgentDefinition 落到全局兜底 —— 档位那一格这一次没有，因为它本来
 * 就长在会话行上。
 */
export interface ModelSource {
  /** 用哪个 AgentDefinition 装（三级解析的第二级与「模型来自定义」那一级的基础参数都在它上面） */
  readonly agentId: string;
  /** 会话级模型覆盖（`null` = 跟随 AgentDefinition） */
  readonly modelId: string | null;
  /** 会话级思考档位（`null` = 跟随 AgentDefinition） */
  readonly thinkingLevel: string | null;
}

export interface ModelAndParams {
  /** AgentDefinition（`definitions.get` 的那一份）：它的 `modelId` 是解析的第二级，`modelParams` 是模型来自定义那一级时的基础参数 */
  readonly definition: AgentDefinition;
  /** 三级解析的结果（唯一实现是 SDK 的 `resolveModel`）；三级都空时 `null` */
  readonly resolved: ResolvedModel | null;
  /** 配置里对应生效模型的那一行 —— 阈值与档位表名都长在它上面；配置里没有这个模型时 `undefined` */
  readonly model: ModelDefinition | undefined;
  /** 请求参数（`undefined` 表示不带覆盖、让模型走自己的出厂参数） */
  readonly params: ChatParams | undefined;
}

/**
 * 这一份材料（一段会话，或一个没有行的一次性会话）的生效模型与请求参数：基础参数取「模型来自
 * 哪一级」那一份，思考档位的补丁叠在上面。
 *
 * 「模型 + 档位补丁」全仓只有这一处实现：装配（`materialsFor`）、换模型与换思考档位两个
 * procedure、一次性会话（`session.transient`）都调它。四路各写一遍的话，用户点了换档位而请求
 * 里带的是另一份参数这种事不会报错，只会在某个厂商那里变成一句 400。
 *
 * 档位名是客户端的选择，请求参数是厂商的方言，两者之间只有档位表能翻译 —— 表由生效模型的
 * `reasoningPreset` 指过来（同一张表还决定客户端能选哪几档）。三种情况都不叠补丁：会话没选档位
 * （`null` 表示跟随定义）、模型没挂档位表、档位名不在表里（客户端与磁盘上那份表不是同一版）。
 *
 * 模型用 `resolveModel` 取：档位属于生效的那个模型，会话换过模型时拿定义上那个会读错表。
 */
export async function modelAndParamsFor(
  deps: ModelAndParamsDeps,
  source: ModelSource,
): Promise<ModelAndParams> {
  const definition = await deps.definitions.get(source.agentId);

  const config = deps.config.read();
  const resolved = resolveModel({
    sessionModelId: source.modelId ?? undefined,
    agentModelId: definition.modelId,
    defaultModel: config.defaultModel,
  });
  const model = config.models.find((item) => item.id === resolved?.modelId);

  // 基础参数取「模型来自哪一级」那一份 —— 唯一实现是 SDK 的 `resolveModelParams`。
  // 会话换过模型时基础参数是空的：定义那份配的是定义自己绑的那个模型，把旧模型的参数
  // （比如另一家的 thinking 形状）发给新模型就是端点 400。
  //
  // `sessionModelParams` 永远是 `undefined`：会话行上没有「会话级参数」这一格（换模型时档位
  // 也一并清掉，这一级从来没有过参数可放）。写出来是为了让读者看见这一格是有意留空的，
  // 而不是去会话行上找一个不存在的字段。
  //
  // 模型三级都空（没有生效模型）时按 `global` 走：那一级没有放参数的地方，SDK 对它就返回
  // `undefined` —— 与「没有模型」这件事对得上。
  const base = resolveModelParams({
    level: resolved?.level ?? "global",
    sessionModelParams: undefined,
    agentModelParams: definition.modelParams,
  });

  // 档位那一份：会话没选档位（`null` 表示跟随定义）就不叠；选了档位而这个模型的声明里没有
  // 那一档，也不叠（没验过的档位发出去就是替用户选了他没选的深度）。
  const level = source.thinkingLevel;
  const patch: ChatParams = {};

  if (level !== null && model?.reasoningLevels?.includes(level as ReasoningLevel) === true) {
    patch.reasoningLevel = level as ReasoningLevel;
  }

  return {
    definition,
    resolved,
    model,
    params: Object.keys({ ...base, ...patch }).length > 0 ? { ...base, ...patch } : undefined,
  };
}
