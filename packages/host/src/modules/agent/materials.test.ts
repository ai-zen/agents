/**
 * 装到 Agent 上的那几颗插件（`materialsFor` 交给运行时的 `plugins`）。
 *
 * 钉住两件事：
 *
 * 1. 硬线真的装上了 —— `ContextGuardPlugin` 与 `SubAgentGuardInstallerPlugin` 一颗都没有
 *    装到 Agent 上时，撞线照样把请求发出去、等端点回错；这件事不会报错，只会让每一次撞线都变成
 *    一次白花的请求。
 * 2. 阈值是取值函数 —— 两条阈值改了不重建 Agent：装配那一刻
 *    算好的数会把用户之后改的数字钉死。这里改一次会话行上的 `guardThreshold`，再从同一颗插件
 *    （以及它给 subagent 装的那一颗）上验一次判定，看的是新值还是旧值。
 *
 * 读新值的办法是触发一次判定（`onInnerLoopStart` / 委派边界上的 `onSubAgentStart`），
 * 不去摸插件内部的字段：字段叫什么、存在第几层是实现细节，而「判定时读的是哪个数」正是要验的
 * 那一件事。护栏「超线就拒」那一套搭法与 `ContextGuardPlugin.test.ts` 同一个：用量只从消息上读。
 */

import { describe, expect, it } from "vitest";

import {
  Agent,
  AgentError,
  AgentNS,
  Message,
  Model,
  type ModelDeclaration,
} from "@ai-zen/agents-core";
import {
  AssetTransportPlugin,
  AutoMigratePlugin,
  McpElicitationPlugin,
  ContextGuardPlugin,
  SubAgentGuardInstallerPlugin,
  type AgentDefinition,
  type AppConfig,
  type WakeMaterials,
} from "@ai-zen/agents-sdk";

import { createBus } from "../../infra/bus.js";
import { openDatabase } from "../../infra/db.js";
import type { HostEvent } from "../events.js";
import { createTranslator } from "../i18n/index.js";
import { noticeTable } from "../notice/table.js";
import { NoticeService } from "../notice/service.js";
import { SessionService } from "../session/service.js";
import { sessionTable } from "../session/table.js";
import type { NewSession, SessionRecord } from "../session/types.js";
import { workspaceTable } from "../workspace/table.js";
import { WorkspaceService } from "../workspace/service.js";
import { materialsFor } from "./materials.js";
import type { MaterialsDeps } from "./materials.js";
import { inboxTable } from "./inbox.js";
import { messageTable } from "../session/messages.js";
import { FormRegistry } from "../form/registry.js";

const input: NewSession = {
  workspaceId: "ws-1",
  name: "1712345678000",
  agentId: "agent-1",
  modelId: "model-1",
  nameSource: "default",
  autoHandoff: false,
  lineage: null,
};

/** 生效模型：硬线 400。会话行不给 `guardThreshold` 时用的就是它 */
const MODEL = {
  id: "model-1",
  name: "模型一",
  endpointId: "ep-1",
};

/** 不连网的模型桩：这些用例只验插件，一个请求都不发 */
class IdleModel extends Model {
  readonly id = "test-model";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: true };

  async *run(): AsyncIterable<never> {}

  protected formatBody(): unknown {
    return {};
  }

  protected async post(): Promise<AsyncIterable<unknown>> {
    return (async function* () {})();
  }

  protected async *formatStream(): AsyncIterable<never> {}

  protected formatError(error: unknown): AgentError {
    return error instanceof AgentError ? error : new AgentError("request-failed", String(error));
  }
}

function newHost() {
  const model = { ...MODEL };
  /** 定义里那两条线（`agentDefinition.update` 改的就是它） */
  const definition: AgentDefinition = {
    id: "agent-1",
    name: "AgentDefinition",
    messages: [],
    tokenThresholds: { handoff: 100, guard: 400 },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const db = openDatabase(":memory:");
  workspaceTable(db).put({ id: "ws-1", name: "项目一", cwd: "/tmp/ws-1", createdAt: 1 });
  const t = createTranslator(() => "zh");
  const events = createBus<HostEvent>();
  const sessions = new SessionService({ sessions: sessionTable(db), events, t });
  // 宿主的日志口这一条路上只当出口：撞硬线那条通知由 `GuardNoticePlugin` 推
  const log = { info: () => {}, warn: () => {}, error: () => {} };
  const notices = new NoticeService({ notices: noticeTable(db), events, log });

  /**
   * 定义与配置：这两条路上只用得到「定义一个模型是谁」「配置里那个模型的两条阈值」。
   *
   * 交接那一格给的是不碰的替身：这条用例问的是插件装没装上、阈值是不是现读的，交接不参与。
   */
  const deps = {
    forms: new FormRegistry({ events, t }),
    workspaces: new WorkspaceService({ workspaces: workspaceTable(db), t }),
    definitions: {
      get: async (): Promise<AgentDefinition> => ({ ...definition }),
    } as unknown as MaterialsDeps["definitions"],
    config: {
      // 每次现读：`model` 是可改的那一份 —— 「改配置里的阈值」这条用例靠它模拟 `config.models.update`
      read: () => ({ defaultModel: "model-1", models: [model] }) as unknown as AppConfig,
    } as unknown as MaterialsDeps["config"],
    messages: messageTable(db),
    inbox: inboxTable(db),
    sessions,
    handoff: {
      automatic: () => ({}) as never,
      automaticMode: async () => null,
    } as unknown as MaterialsDeps["handoff"],
    assetPort: { readAsset: () => undefined },
    notices,
    t,
    onError: () => {},
  } as MaterialsDeps;

  return { deps, sessions, notices, model, definition };
}

/** 一条带用量的 AgentDefinition 消息：护栏只从消息上读用量 */
function answered(promptTokens: number): AgentNS.Message {
  return new Message({
    role: AgentNS.Role.Assistant,
    status: AgentNS.MessageStatus.Completed,
    content: "上一句回答",
    usage: { prompt_tokens: promptTokens, completion_tokens: 1, total_tokens: promptTokens + 1 },
  });
}

/** 假 Agent：护栏只看 `agent.messages` */
function fakeAgent(promptTokens: number) {
  return { messages: [answered(promptTokens)] };
}

function innerLoopCtx(agent: unknown): never {
  return { agent, body: { messages: [] } } as never;
}

function pluginOf<T>(materials: WakeMaterials, type: new (...args: never[]) => T): T {
  const found = (materials.plugins ?? []).find((plugin) => plugin instanceof type);
  if (found === undefined) throw new Error(`plugins 里没有 ${type.name}`);
  return found as T;
}

describe("装到Agent上的插件", () => {
  it("五颗插件都装上了（含 MCP elicitation 的表单通道），阈值是取值函数", async () => {
    const host = newHost();
    const session: SessionRecord = host.sessions.create(input);

    const materials = await materialsFor(host.deps, session);

    // 四颗：软线（自动交接）、硬线、硬线的 subagent 安装器、附件重建
    expect(materials.plugins?.some((plugin) => plugin instanceof AutoMigratePlugin)).toBe(true);
    expect(materials.plugins?.some((plugin) => plugin instanceof ContextGuardPlugin)).toBe(true);
    expect(
      materials.plugins?.some((plugin) => plugin instanceof SubAgentGuardInstallerPlugin),
    ).toBe(true);
    expect(materials.plugins?.some((plugin) => plugin instanceof AssetTransportPlugin)).toBe(true);
    // MCP elicitation：服务器中途问过来的表，得知道该挂到哪一段会话下（这一段）
    expect(materials.plugins?.some((plugin) => plugin instanceof McpElicitationPlugin)).toBe(true);

    // 会话行没给 `guardThreshold`：按 Agent 定义上的 400 判 —— 500 超线，拒
    const guard = pluginOf(materials, ContextGuardPlugin);
    const agent = fakeAgent(500);
    await expect(guard.onInnerLoopStart(innerLoopCtx(agent))).resolves.toEqual(expect.any(String));

    // 改会话行上的阈值（不重建 Agent）：同一颗插件下一次判定读到的是 600，500 不再超线
    host.sessions.update(session.id, { guardThreshold: 600 });
    await expect(guard.onInnerLoopStart(innerLoopCtx(agent))).resolves.toBeUndefined();

    // subagent 那一侧同源：现在才委派，装到它身上的护栏读到的也是 600（装配那一刻是 400）
    const installer = pluginOf(materials, SubAgentGuardInstallerPlugin);
    const subAgent = new Agent({ model: new IdleModel() });
    installer.onSubAgentStart({ subAgent } as never);
    await expect(
      subAgent.dispatchHook("onInnerLoopStart", innerLoopCtx(fakeAgent(500))),
    ).resolves.toBeUndefined();

    // 反过来也验一次：阈值调小到 300，同一颗插件立刻按新值拒
    host.sessions.update(session.id, { guardThreshold: 300 });
    await expect(guard.onInnerLoopStart(innerLoopCtx(agent))).resolves.toEqual(expect.any(String));
  });

  /**
   * 阈值是**装配那一刻的定义快照**；会话行上的覆盖才是现读的。
   *
   * 这条钉住语义分工：阈值是 agent 的策略（`AgentDefinition.tokenThresholds`），改它走
   * `agentDefinition.update` —— 那个写入口会重建这一段会话（`reloadDefinition` →
   * `materialsFor`），所以快照不会停在旧值上。会话行上的 `guardThreshold` 是这一段的临时覆盖，
   * 由会话那一侧现读，改完立刻生效。
   */
  it("阈值是定义快照（重建后才换），会话行覆盖当场生效", async () => {
    const host = newHost();
    const session: SessionRecord = host.sessions.create(input);
    const materials = await materialsFor(host.deps, session);
    const guard = pluginOf(materials, ContextGuardPlugin);
    const agent = fakeAgent(500);

    // 定义上那条硬线是 400：500 超线，拒
    await expect(guard.onInnerLoopStart(innerLoopCtx(agent))).resolves.toEqual(expect.any(String));

    // 定义改了但没重建：同一颗插件仍按装配那一刻的 400 判
    host.definition.tokenThresholds = { handoff: 100, guard: 800 };
    await expect(guard.onInnerLoopStart(innerLoopCtx(agent))).resolves.toEqual(expect.any(String));

    // 重建（写入口做的就是这件事）：这一颗新的按 800 判，500 不再超线
    const rebuilt = await materialsFor(host.deps, host.sessions.create(input));
    const freshGuard = pluginOf(rebuilt, ContextGuardPlugin);
    await expect(freshGuard.onInnerLoopStart(innerLoopCtx(agent))).resolves.toBeUndefined();

    // 会话行上的覆盖是现读的：调回 200 之后，同一颗插件立刻按新值拒
    host.sessions.update(session.id, { guardThreshold: 200 });
    await expect(guard.onInnerLoopStart(innerLoopCtx(agent))).resolves.toEqual(expect.any(String));
  });
});
