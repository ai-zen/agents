/**
 * 定义域的写规则：建一条、改一条、恢复出厂，各自「写之前那几判」与「要落盘的那一份」。
 *
 * 规则照旧版 `reference/agents/packages/host/src/modules/config/agents.ts`（`AgentDefinitionService`）
 * 逐条搬来，换的只是「在哪儿写」：旧版写在自带的 `AgentRepository` 上，这里把算好的那份文档交给
 * `Definitions.write()` —— 全仓只有那一个写口（落盘 + 把目录重读一遍），与配置那一侧「规则在
 * `config/models.ts`、写盘只在 `Config.patch()`」同一个分工：过程里谁也不自己写文件。
 *
 * 五条口径写在这里，因为它们是这一域共同的：
 *
 * 1. **文件名就是 id**（`<数据根>/agents/<id>.json`）。这条判据在 `Definitions.isAgentId` 一处，
 *    这里只负责把它答成一句人话（旧版 `agents.ts:190-198`）。
 * 2. **`id` 不可改**（`agent-id-immutable`）。入参那一层的类型里它本来就不在可改的那几格里
 *    （旧版 `Partial<Omit<AgentDefinition, "id" | "createdAt">>`），但线上那一层是宽松形状
 *    （`borrowedSchema`），类型挡不住真发过来的一格 `id`；而它一旦能改，默认项、会话行、别人定义
 *    里的 subagent 权限就一起改指 —— 那不是一次「改个名字」。
 * 3. **`custom` 由写这一笔的人定，不由提交上来的那一格数据定**。建一条、改一条都置 `true`（这一条
 *    从此归用户：下一次启动的出厂同步整条不动它），`reset` 置回 `false`（重新归入托管）。这一位与
 *    图片模型那一格是同一件事（`config/models.ts` 的 `createImageModel` 注释里那段理由照抄即可：
 *    归属是写这一笔的时候定下的，不是提交上来的数据说了算）。旧版 `AgentDefinitionService` 的
 *    `add` / `update` 漏了这一格（只在 `reset` 置 `false`），靠客户端自己带 `custom: true` 上来；
 *    本仓按上面这条口径补上 —— 否则「改过的定义启动时整条不动」在宿主这一侧没有一处兑现。
 * 4. **写进去之后必须还能用**：模板里要有一条 system 消息、四维权限每维只能是 `allow` / `deny` 其一、
 *    绑的模型要在配置里、两条用量线要成对且交接线低于防护线。写进去的那几格坏了，失败会发生在很久
 *    之后那一句请求里（取工具那一刻、模型开始乱答的那一刻），那时已经看不清是谁写的。
 * 5. **恢复出厂只认交进来的那一份里的那一条**：出厂这一版只带一条主 Agent 定义，`reset` 认的就是它
 *    （见 `definitionToReset`）—— 换一套出厂清单的宿主，可恢复的那一条跟着它换。
 *
 * ## 旧版有、这一版没有的两判
 *
 * - **subagent 的 `function` 那一组**（函数名非空、`parameters` 是一段合法的 JSON 且是对象）：本仓
 *   把子代理放在定义表之外（它住 `sub-agents/`，由 `subagents/` 那一域自己读盘），所以经由
 *   `config.agents.*` 写进来的文档里，`function` 那一格没有读者；判据跟着它一起留在那一域。
 * - **写完之后的广播与重装**（旧版发 `agentDefinition` 事件、让用这一条的会话重装一遍）：本仓没有
 *   重装这一层，`Definitions` 写完之后自己把目录重读一遍，运行期读的就是新的那份（见
 *   `Definitions.write` 的注释）。
 */
import { AgentNS } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import { asArray, asRecord, textOf } from "../app/document.js";
import { HostError } from "../link/hostError.js";
import { dimensionSchema } from "./Permissions.js";
import { isAgentId } from "./Definitions.js";

/**
 * 这一域写之前要读的那三格：目录里那几份定义、「绑的模型在不在配置里」要看的那份配置，以及
 * 恢复出厂要换回去的那一份出厂清单（`app.seed`：注入进来的那一份，不是 sdk 里某个常量）。
 */
export type DefinitionEditDeps = Pick<App, "definitions" | "config" | "seed">;

/**
 * 一笔写好、等落盘的那一份：`id` 是文件名，`document` 是文件内容。
 * 交回这一对而不是光一个文档：写口要的是「写到哪个 id 上」，而 id 只能从校验过的那一份里取。
 */
export interface PendingDefinition {
  readonly id: string;
  readonly document: Record<string, unknown>;
}

/**
 * 取一条定义（不在就拒）。`get` / `update` / `delete` 进门那一判：
 * 「没有这一条」与「这一条坏了（读不出来，`load()` 跳过了它）」在这里是同一个答案 —— 客户端能做的
 * 动作也只差一个「重写一份」（走 `create`，而不是 `update` 一个不存在的 id）。
 */
export function definitionOrThrow(app: DefinitionEditDeps, id: string): Record<string, unknown> {
  const document = app.definitions.document(id);
  if (document === undefined) throw agentMissing(id);
  return document;
}

/**
 * 建一条定义（旧版 `AgentDefinitionService.add`，`agents.ts:73-113`）。
 *
 * 同 id 再建一次是**拒**，不是静默覆盖（`agent-exists`）：id 是别人引用一条定义的唯一方式（默认项、
 * 会话行、别人定义里的 subagent 权限，记的都是这个字符串）。同 id 两条定义并存之后，「客户端引用的
 * 是哪一条」这件事没有答案 —— 它不报错，只会让某一段会话悄悄用上另一份提示词。改已有的那一条走
 * `update`（同一份文件、同一个写口）。
 *
 * 冲突这一判排在校验之后：id 连文件名都不成立时，用户该看见的是「这个 id 不能用」，而不是
 * 「这个 id 已经有了」。
 */
export function definitionToAdd(
  app: DefinitionEditDeps,
  definition: Record<string, unknown>,
): PendingDefinition {
  const now = new Date().toISOString();
  // `custom` 摆在最后：归属是写这一笔的时候定下的，不由提交上来的那一格说了算（见文件头第 3 条）
  const document = validated(app, { ...definition, createdAt: now, updatedAt: now, custom: true });
  const id = textOf(document.id) ?? "";

  if (app.definitions.document(id) !== undefined) {
    throw new HostError(
      "invalid-params",
      "agent-exists",
      `已经有 id 为「${id}」的助手定义了：改它走 update`,
      { entity: "agentDefinition", agentDefinitionId: id },
    );
  }
  return { id, document };
}

/**
 * 改一条定义（旧版 `AgentDefinitionService.update`，`agents.ts:127-145`）：`change` 里给出的那几格
 * 盖到当前那份上，其余（名字、提示词、`function`、用户自己加的格子）原样留着 —— 整份文档合并，
 * 不是拿交上来那份替换。
 *
 * **没改动就不写盘**（旧版同一条判据）：合出来与当前那份逐字一样（时间戳不算），就原样交回当前那份。
 * 判据是「用户改动了什么」，不是「用户点了保存」：一次没带改动的保存不该产生一次写盘（文件被重写、
 * `updatedAt` 被推到当前时刻，客户端那一栏就显示「刚刚改过」而用户什么也没改），也不该把一条还没被
 * 改过的出厂定义认领成用户的（`custom` 只在真的改了才置）。
 *
 * 校验照旧版跑在「合出来的那一份」上：一次只交一格也会把整条重新判一遍 —— 盘上那一条本来就不合规
 * （手改坏的）时，任何一次保存都该把这句话说出来，而不是让它静静躺着。
 */
export function definitionToUpdate(
  app: DefinitionEditDeps,
  id: string,
  change: Record<string, unknown>,
): PendingDefinition {
  const current = definitionOrThrow(app, id);

  const patch: Record<string, unknown> = { ...change };
  if ("id" in patch) {
    if (textOf(patch.id) !== id) throw agentIdImmutable(id, patch.id);
    // 同一个 id 照旧写：这条路上那一格只是「我改的是哪一条」，不是一次改名
    delete patch.id;
  }

  // `id` 放在最后：盘上那一份是手写的、压根没写 `id` 时，落盘的这一份要补上（文件名就是它的 id）
  const merged: Record<string, unknown> = { ...current, ...patch, id };
  const next = validated(app, {
    ...merged,
    custom: true,
    updatedAt: new Date().toISOString(),
  });

  if (withoutTimestamps(merged) === withoutTimestamps(current)) return { id, document: current };
  return { id, document: next };
}

/**
 * 恢复出厂（旧版 `AgentDefinitionService.reset`，`agents.ts:146-188`）：**整条**换回出厂那一份，并把
 * `custom` 置回 `false`（重新归入托管）。
 *
 * 整条换，不是把出厂那几格叠到用户那份上：恢复出厂之后要给用户的是「出厂长什么样」，用户此前改过的
 * 名称、提示词、权限、自己加的格子一并退场。`custom: false` 之后，下一次启动的出厂同步会继续按出厂
 * 内容校它的 `messages` —— 那正是「重新归入托管」。
 *
 * 用户自建的那一条没有「出厂」可言 → 拒（`agent-not-in-catalog`，旧版同一处 `not_found`）：想删就删，
 * 想改就改，谈不上恢复。
 *
 * **不跑 `validated`**（旧版同一条）：出厂那一份是装配方交进来的文档，形状由 `app/seed.ts` 的类型
 * 保证；而它绑的模型可能已经被用户删掉了 —— 要求「绑的模型在配置里」才能恢复出厂，等于让这个动作在
 * 最需要的时候失败。
 *
 * 文件不在（删过、手改坏了读不出来）照样恢复：写进去的是整条文档，与旧文件里剩了什么无关，而恢复
 * 出厂正是那种处境下的出路。
 */
export function definitionToReset(app: DefinitionEditDeps, id: string): PendingDefinition {
  // 可恢复的那一条就是交进来的那一份主定义：定义表读的是 `agents/`，而默认子代理住在 `sub-agents/`
  // （那一层归子代理域，`bootstrap.ts` 只负责在缺的时候写一份，恢复出厂这条路碰不到它）
  const factory = id === app.seed.agent.id ? app.seed.agent : undefined;
  if (factory === undefined) throw agentNotInCatalog(id);

  const current = app.definitions.document(id);
  const now = new Date().toISOString();
  return {
    id,
    document: {
      ...factory,
      // 明确写出来，不留一个「缺省」让人猜（`custom` 是「这一条归谁」的唯一判据）
      custom: false,
      // 创建时间是这份文件的出生时间，恢复出厂不重造它；文件不在时就是现在
      createdAt: textOf(current?.createdAt) ?? now,
      updatedAt: now,
    },
  };
}

/**
 * 要落盘的那一份过一遍判据（旧版 `AgentDefinitionService.validated`，`agents.ts:190-345`）。
 * 次序也是旧版的：标识 → 模板 → 权限 → 模型 → 两条线。每一类各一个业务码，一句话一条。
 */
function validated(
  app: DefinitionEditDeps,
  document: Record<string, unknown>,
): Record<string, unknown> {
  const id = textOf(document.id);
  if (id === undefined || !isAgentId(id)) {
    throw new HostError(
      "invalid-params",
      "agent-id-invalid",
      `「${String(document.id ?? "")}」不能当助手定义的 id：id 同时是文件名（agents/<id>.json），只能有字母、数字、点、下划线与连字符，且不能用点、下划线、连字符开头`,
      { entity: "agentDefinition", agentDefinitionId: document.id },
    );
  }

  // 模板里没有系统提示 = 这一条定义没有身份：它会以任何一句话为准则去答，而文件本身看得过去
  if (
    !Array.isArray(document.messages) ||
    !document.messages.some((message) => asRecord(message).role === AgentNS.Role.System)
  ) {
    throw new HostError(
      "invalid-params",
      "agent-system-message-missing",
      `助手定义「${id}」的模板里至少要有一条 role 为 system 的消息：没有它，这一条定义就没有自己的身份`,
      { entity: "agentDefinition", agentDefinitionId: id },
    );
  }

  // 四维各判各的：某一维写了就只能是 `allow` / `deny` 之一，且那一列是字符串数组。
  // 整格没写是合法的（读的那一侧折成「这一维一个都不放行」，`Permissions.ts` 的 `DENY_ALL`）
  if (document.permissions !== undefined && document.permissions !== null) {
    const permissions = asRecord(document.permissions);
    for (const dimension of dimensionSchema.options) {
      const cell = permissions[dimension];
      if (cell === undefined) continue;

      const rule = asRecord(cell);
      const allow = rule.allow;
      const deny = rule.deny;
      // 两列同现（或都不出现）：读的那一侧会按「那一维全拒」折，但那是运行期的一次安静降级 ——
      // 会话开着、用户问了一句，才在取工具那一刻发现「怎么什么都没了」
      if ((allow === undefined) === (deny === undefined)) {
        throw new HostError(
          "invalid-params",
          "agent-permission-ambiguous",
          `助手定义「${id}」的 ${dimension} 权限只能写 { allow: [...] } 或 { deny: [...] } 其一：两列都给不行，两列都不给也不行`,
          { entity: "agentDefinition", agentDefinitionId: id, dimension },
        );
      }

      const names = allow ?? deny;
      if (!Array.isArray(names) || names.some((name) => typeof name !== "string")) {
        throw new HostError(
          "invalid-params",
          "agent-permission-names",
          `助手定义「${id}」的 ${dimension} 权限必须是一串名字（字符串数组）`,
          { entity: "agentDefinition", agentDefinitionId: id, dimension },
        );
      }
    }
  }

  // 绑着一个不在配置里的模型：下一次建会话会在解析模型那一步失败，而界面上看不出原因
  const modelId = textOf(document.modelId);
  if (modelId !== undefined && !hasModel(app, modelId)) {
    throw new HostError(
      "invalid-params",
      "agent-model-missing",
      `配置里没有 id 为「${modelId}」的模型`,
      { entity: "model", modelId },
    );
  }

  // 两条用量线：写进去就一定跑不起来的组合拦在门口。硬线不高于软线时，交接要等上下文最满那一刻才
  // 触发，而那一刻请求已经被硬线拦掉 —— 这段会话从此只会撞墙，交接永远轮不到
  const thresholds = asRecord(document.tokenThresholds);
  const handoff = thresholds.handoff;
  const guard = thresholds.guard;
  if (typeof handoff !== "number" || typeof guard !== "number") {
    throw new HostError(
      "invalid-params",
      "agent-thresholds-missing",
      `助手定义「${id}」的两个用量阈值都得是数字：tokenThresholds.handoff 与 tokenThresholds.guard`,
      { entity: "agentDefinition", agentDefinitionId: id },
    );
  }
  if (handoff >= guard) {
    throw new HostError(
      "invalid-params",
      "agent-thresholds-inverted",
      `助手定义「${id}」的交接阈值是 ${handoff}，防护阈值是 ${guard}：交接线必须低于防护线，否则要等请求已经被挡下来才轮得到交接`,
      { entity: "agentDefinition", agentDefinitionId: id, handoff, guard },
    );
  }

  return document;
}

/**
 * 模型在不在配置里。读的是配置的**文档**（`Config.read()`）：`Config.reload()` 折表时只认「有 id 的
 * 行」，所以「有这一行且 id 对得上」与它的判据是同一句（默认项那几笔也是这么判的，
 * `config/procedures.ts` 的 `hasId`）。
 */
function hasModel(app: DefinitionEditDeps, id: string): boolean {
  return asArray(app.config.read().models).some((row) => textOf(asRecord(row).id) === id);
}

/** 抹掉两个时间戳之后的那一份文本：「这次改了没有」不把写盘那一刻算进去 */
function withoutTimestamps(document: Record<string, unknown>): string {
  const { createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = document;
  return JSON.stringify(rest);
}

/** 旧版 `notFound`：这个 id 上本来就没有一份定义（客户端传错了，或者它刚被别处删掉） */
function agentMissing(id: string): HostError {
  return new HostError(
    "not-found",
    "agent-missing",
    `这份数据根上没有 id 为「${id}」的助手定义：agents/${id}.json 不在`,
    { entity: "agentDefinition", agentDefinitionId: id },
  );
}

/** 不是出厂的那一条：没有「出厂」可言的东西谈不上恢复（旧版 `not_found`，本仓与模型那八笔同一码风） */
function agentNotInCatalog(id: string): HostError {
  return new HostError(
    "not-found",
    "agent-not-in-catalog",
    `「${id}」不是这一版出厂带的助手定义：没有出厂定义可以恢复`,
    { entity: "agentDefinition", agentDefinitionId: id },
  );
}

function agentIdImmutable(id: string, next: unknown): HostError {
  return new HostError(
    "invalid-params",
    "agent-id-immutable",
    `助手定义「${id}」的 id 不能改：默认项、会话行与别的定义里的 subagent 权限都按 id 指到它，改名会让它们一起悄悄改指`,
    { entity: "agentDefinition", agentDefinitionId: id, nextId: next },
  );
}
