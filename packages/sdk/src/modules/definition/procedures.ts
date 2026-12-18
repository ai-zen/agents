/**
 * 定义面的六条过程：列、取、建、改、删、恢复出厂。
 *
 * 名字照旧版线上那一组 —— 旧版挂在 `config` 路由器下的 `agents` 那一栏（`reference/agents/packages/
 * host/src/modules/api/config.ts:210` 交出去、形状在同目录的 `agentDefinition.ts:30-108`），所以线上
 * 就叫 `config.agents.list` / `.get` / `.create` / `.update` / `.delete` / `.reset`。形状也照旧版：
 * `list` 交回一列定义、`get` / `create` / `update` / `reset` 交回 `{ definition }`、`delete` 交回
 * `{ agentId }`。
 *
 * 这一批与 `config/mcp/*` 一样是「域在这边、名字在 `config.` 下面」（旧版就是那么挂的）：定义也是
 * 配置的一种 —— 凡是读盘拿到的「该怎么跑」都算配置，只是它一份文件一条。名字取 `agents` 而不是
 * `definitions`：会话行上那一格就叫 `agentId`，两个名字指的是同一个字符串。
 *
 * 这一层做四件事：把入参摊给 `definition/edits.ts`（写之前的全部判据）、把算好的那一份交给
 * `Definitions.write()`（唯一的写口）、写完让用着它的那几段活会话重装（`definition/reload.ts`，
 * 账 2.21 / 2.22），以及做完「删了默认项指着的那一条」这一件跨域的事。
 *
 * 出参的形状用借来的（`borrowedSchema`）：定义的字段在 `definition/Definitions.ts`（运行时那几格）与
 * 盘上那份文档（编辑器要的那几格）两处声明，这里不抄第三份 —— 抄一份的代价是抄漏一格不报错，只让
 * 客户端安静地少一个字段。
 */
import { z } from "zod";

import { borrowedSchema, procedure, type HandlersOf } from "../../link/Procedures.js";
import type { App } from "../../app/App.js";
import {
  definitionOrThrow,
  definitionToAdd,
  definitionToReset,
  definitionToUpdate,
  type PendingDefinition,
} from "./edits.js";
import { reloadDefinition } from "./reload.js";

/** 一条定义的整份文档（盘上那一份，一格不少） */
const definitionDocument = borrowedSchema<Record<string, unknown>>();

/** 出参的那一格：改完之后的那一条本身，客户端不必自己把补丁叠到手里那份快照上 */
const definitionResult = z.object({ definition: definitionDocument });

/** 动一个已经存在的定义时，入参只需要它的 id */
const agentIdInput = z.object({ agentId: z.string() });

export const definitionProcedures = {
  /**
   * 列。次序按文件名（`Definitions.documents()` 每次交出去现排一遍），同一份目录两次列出来的次序因此可比。
   * 读不出来、JSON 坏了的那一条**不在**这一列里（`load()` 跳过它并记了一句）—— 列一份读不懂的
   * 残骸出来，客户端只会把它当成一条能用的定义渲染给用户。
   */
  "config.agents.list": procedure({
    kind: "query",
    input: z.void(),
    output: z.array(definitionDocument),
  }),

  /** 取一条。不在就拒（`agent-missing`）：回一个空对象当「没找到」，客户端会把它当成一条空定义 */
  "config.agents.get": procedure({
    kind: "query",
    input: agentIdInput,
    output: definitionResult,
  }),

  /**
   * 建一条。入参是这一条定义本身（旧版 `agentDefinition.ts:46` 的 `z.custom<Omit<AgentDefinition,
   * "createdAt" | "updatedAt">>()`）；`custom` 与两个时间戳由宿主写，不看提交上来的那几格
   * （`definition/edits.ts` 的 `definitionToAdd`）。
   */
  "config.agents.create": procedure({
    kind: "mutation",
    input: z.object({ definition: definitionDocument }),
    output: definitionResult,
  }),

  /**
   * 改一条。`change` 是同一份定义里要改的那几格（旧版 `Partial<Omit<AgentDefinition, "id" |
   * "createdAt">>`）：给的几格盖上去，其余的留着。`id` 不在可改的那几格里 —— 线上这一层不拦
   * （那是一格宽松形状），`definition/edits.ts` 在运行期拒（`agent-id-immutable`）。
   */
  "config.agents.update": procedure({
    kind: "mutation",
    input: z.object({ agentId: z.string(), change: borrowedSchema<Record<string, unknown>>() }),
    output: definitionResult,
  }),

  /** 删一条。出参是那一格的 id（旧版 `agentDefinition.ts:88-90`）：客户端据此把那一行从界面上抹掉 */
  "config.agents.delete": procedure({
    kind: "mutation",
    input: agentIdInput,
    output: z.object({ agentId: z.string() }),
  }),

  /** 恢复出厂：整条换回出厂那一份，并把 `custom` 置回 `false`（重新归入托管） */
  "config.agents.reset": procedure({
    kind: "mutation",
    input: agentIdInput,
    output: definitionResult,
  }),
} as const;

export function definitionHandlers(app: App): HandlersOf<typeof definitionProcedures> {
  return {
    "config.agents.list": () => app.definitions.documents(),

    "config.agents.get": ({ agentId }) => ({ definition: definitionOrThrow(app, agentId) }),

    "config.agents.create": async ({ definition }) => ({
      // 本来没有这一条：`before` 是 `undefined`，写完之后照同一条路走一次重装
      definition: await rewritten(app, definitionToAdd(app, definition), undefined),
    }),

    /**
     * 改一条，然后让用着它的那几段活会话重装（账 2.21 / 2.22）。
     * `before` 要在写之前取：`rewritten` 拿它与写完之后交回的那一份比，判「真的改过没有」。
     */
    "config.agents.update": async ({ agentId, change }) => {
      const before = definitionOrThrow(app, agentId);
      return { definition: await rewritten(app, definitionToUpdate(app, agentId, change), before) };
    },

    /**
     * 删一条。默认项（`defaultAgent`）指着它时，那一格跟着清掉 —— 留着它指向一条不存在的
     * 定义，下一次新建会话会在解析模型那一步失败，而界面上看不出原因。
     *
     * **各层都清**（`clearDefaultAgent`）：数据根那一份与每个项目那一份各自一份 `settings.json`，
     * 只清数据根那一份的话，某个项目里写的那个默认助手就成了悬空引用。
     *
     * 这是两份文件，也就是两次写（旧版 `agents.ts:135-144` 的注释说要「同一次保存」，可两份文件做
     * 不到一次写）：次序照旧版 —— 先删定义、再清默认项。反过来失败时留在盘上的是「默认项指着一条
     * 还在的定义」，那是自洽的。
     *
     * 那一格是**设置**（`TRD.md` §18.4：默认项那五格算设置），所以清的是 `settings.json` 里那一行
     * （`app.settings.reset`），不是 `config.json` 的旧位置 —— 写旧位置的话设置里那个默认项依旧指着
     * 一条已经不在的定义。
     *
     * 删一条定义不看还有几段会话在用它（旧版同一条）：「删之前说清还有谁指它」是端点到模型那条路上
     * 的校验，定义这一条需求里没有这道。
     */
    "config.agents.delete": async ({ agentId }) => {
      // 先确认存在：`Definitions.write(id, undefined)` 把「本来就没有」也当成功，那样客户端会以为
      // 自己删掉了一条定义
      definitionOrThrow(app, agentId);
      await app.definitions.write(agentId, undefined);
      await clearDefaultAgent(app, agentId);
      return { agentId };
    },

    /** 恢复出厂：整条换回出厂那一份，然后与 `update` 一样重装（判据也同一条：真的改过才重装） */
    "config.agents.reset": async ({ agentId }) => {
      const pending = definitionToReset(app, agentId);
      // 恢复出厂认的是「出厂有的那一条」，文件在不在都能恢复 —— 所以这里不能先拿
      // `definitionOrThrow` 判一次存在（那会把「这一条不在」变成一个这里本来不管的拒绝）
      const before = app.definitions.document(agentId);
      return { definition: await rewritten(app, pending, before) };
    },
  };
}

/**
 * 删掉一条定义之后：**各层**（数据根那一份与每个项目那一份）里指着它的 `defaultAgent` 清掉。
 *
 * 只清数据根那一份是不够的（`TRD.md` §18.3：设置是两层）：项目那一份里写着自己那个默认助手的，
 * 删掉那一条之后它在那个项目里就是一个悬空引用 —— 下一次新建会话会拿一个不存在的 id 去解析，
 * 而界面上看不出原因。
 *
 * 只写本来就写着那一格的那一层：项目那一份没有 `defaultAgent` 时，它读的本来就是数据根那一份
 *（刚清掉的那一份）——往它的文件里插一行，是替用户做了一个他没做过的决定。
 */
async function clearDefaultAgent(app: App, agentId: string): Promise<void> {
  if (app.settings.defaultAgent === agentId) await app.settings.reset("defaultAgent");
  for (const workspace of app.workspaces.list()) {
    const scope = await app.settings.forCwd(workspace.cwd);
    if (scope.defaultAgent === agentId) await scope.reset("defaultAgent");
  }
}

/** 算好的那一份交给唯一写口；它交回的才是盘上那一份（没改动时就是当前那份，一个字没写） */
async function written(app: App, pending: PendingDefinition): Promise<Record<string, unknown>> {
  return await app.definitions.write(pending.id, pending.document);
}

/**
 * 写一笔，然后在**真的改过**的时候把用着它的那几段活会话重装一遍（账 2.21「代价说在前面」、
 * 账 2.22「重装之后输出闸保持原样」两行的落点）。
 *
 * 这一笔走的是同一条路（`written` → 唯一写口），重装接在它后面而不是每个过程自己记得 —— 与旧版
 * 同一处分工：`reference/agents/packages/host/src/modules/api/agentDefinition.ts:110-121` 的
 * `reload(deps, agentId)` 由 `create` / `update` / `reset` 三条各叫一次。
 *
 * 「真的改过」由写口自己说：`Definitions.write` 在文档与盘上那份逐字相同（`updatedAt` 那一格除外）
 * 时不写盘、原样交回当前那一份 —— 于是「交回的与改动前的逐字一样」就是没改动。这一判必须有：
 * 重装会中断在途的那一轮，空做一次同样是代价（旧版 `agentDefinition.ts:67-70` 同一个判据）。
 *
 * `before` 为 `undefined` 是「本来没有这一条」（建一条，或者恢复出厂时那一份文件不在）：新定义此刻
 * 还不会有会话用着，这一次重装等于空动作，但仍走同一条路 —— 旧版同一条理由
 *（`agentDefinition.ts:38-42`）：「定义改过之后要重装」只有一处，不在每个写口自己记得。真有会话
 * 先指着这一个 id 时，这条路恰好把它也换上。
 */
async function rewritten(
  app: App,
  pending: PendingDefinition,
  before: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  const document = await written(app, pending);
  if (before === undefined || JSON.stringify(document) !== JSON.stringify(before)) {
    await reloadDefinition(app, pending.id);
  }
  return document;
}
