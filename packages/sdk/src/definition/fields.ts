/**
 * 一份定义文档里那几格怎么读：四维权限、以及「它是不是一把可被委派的工具」。
 *
 * 读的人有两个：`Definitions`（数据根下 `agents/` 与 `sub-agents/` 那两份目录，运行期与编辑器的
 * 读者）与子代理那一域（项目层 `.agents/sub-agents` 与数据根那一层，只读 `function` 那一格与造工具
 * 要的那几样）。两处各写一套读法，「盘上读得出、项目里读不出」这类分叉就没人能查，所以折法只在这里。
 *
 * 折出来的都是**值**，不是「盘上写了什么」：坏的那一格退回缺省并记一句，不让一行写错的配置把整台
 * 宿主拖住。退回哪个缺省是有讲究的，逐格写在各自的注释里。
 *
 * 两条用量阈值不在这一份里：它们是模块的扩展格（`TRD.md` §4.2），从文件里读哪一个键、缺了算谁的
 * 缺省，都由认领它的模块说（`plugins/handoff/cells.ts` 与 `plugins/guard/cells.ts`）。这里记下它为什么
 * 不在：核心一旦自己读那一格，不装那个模块的宿主也还认得它。
 *
 * 这一份文件谁也认不得的格（`reportUnknownFields`）也在这里：两份文件（`agents/<id>.json` 与
 * `sub-agents/*.json`）的读者各有两个，它们对「哪一格是未知格」必须给出同一个答案。
 */
import type { AgentNS } from "@ai-zen/agents-core";

import { asRecord, textOf } from "../app/document.js";
import type { Log } from "../app/ports.js";
import type { RowCells } from "../app/Rows.js";
import { DENY_ALL, type Permissions, permissionsIn } from "./Permissions.js";

/**
 * 定义文件里核心自己认得的那几格：读的（`id` / `modelId` / `permissions` / `messages`）、写进去的
 *（`custom` 与两个时间戳）、这一代的印记（`version`）、编辑器看得到的那两个名字格，加上 `function`
 *（子代理那一域按它认这一条定义也是一把工具，下面的 `subAgentFunctionOf`）。
 *
 * 模块认的那几格不在这里：它们由认领方说来（`app.rows.claims("definition")` 的 `fileKey` 顶上那一段），
 * 这一份文件里因此一个模块的键名都不出现（§4.2）。
 */
const DEFINITION_FIELDS = [
  "id",
  "name",
  "description",
  "modelId",
  "permissions",
  "messages",
  "function",
  "custom",
  "createdAt",
  "updatedAt",
  "version",
] as const;

/**
 * 这一份文件里谁也不认的那几格：不删、不改写，但点名一句（`TRD.md` §4.3 末句那一口径；设置的未知键
 * 同一条，`settings/Settings.ts` 的 `reportUnknown`）。
 *
 * 两个读口共用它：助手定义 `agents/<id>.json`（`definition/Definitions.ts`）与子代理 `sub-agents/*.json`
 *（`plugins/subagents/discover.ts`）—— 两份是同一个文件形状，两处各写一遍就会对同一个键给出两个答案。
 *
 * 认的是 {@link DEFINITION_FIELDS} 与认领方那几格（`fileKey` 点上那一段）。认领表里没装的模块，它
 * 那一格这里也不认 —— 那正是 §4.2「不装哪个模块、它那几格就不存在」在文件上的样子。
 *
 * 同一个文件的同一个格只说一次：两个读口都是重读的（定义表那一边 `refresh()` 在每一次会话唤醒时读
 * 同一个文件；子代理那一边每一次 `workspace.reload` 重扫那几份），每趟说一句就等于没有（§18.3「一句
 * 刷满屏」）。那一格从文件里没了就把它忘掉，之后再加回来会再说一次。
 */
export function reportUnknownFields(
  raw: Record<string, unknown>,
  file: string,
  claims: readonly RowCells[],
  log: Log,
  unknownSaid: Map<string, ReadonlySet<string>>,
): void {
  const known = new Set<string>([
    ...DEFINITION_FIELDS,
    ...claims
      .map((cells) => cells.fileKey?.split(".")[0])
      .filter((key): key is string => key !== undefined),
  ]);
  const keys = Object.keys(raw).filter((key) => !known.has(key));
  const previous = unknownSaid.get(file) ?? new Set<string>();
  for (const key of keys) {
    if (previous.has(key)) continue;
    log.warn(`Cannot read ${key} of "${file}": unknown field, ignored`);
  }
  unknownSaid.set(file, new Set(keys));
}

/**
 * 「这一条定义也是一把工具」的那一格：有它就能被父 Agent 委派。
 *
 * `parameters` 是一份 JSON Schema 的**对象**。编辑器里写的是文本，写盘之前由 `definition/edits.ts`
 * 解析成对象（旧版 `agents.ts:195-198` 同一条缝），于是盘上与这句话里都只有对象这一种形状。
 */
export interface SubAgentFunction {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}

/**
 * 定义上那一格：折成四维各一格（`permissionsIn`，两种旧写法都认、逐维折、逐维报错）。
 *
 * 折法只写在 `Permissions.ts` 那一处：盘上这份由这里折，直接调装配的调用方由 `Assembly` 那一头
 * 折同一份代码 —— 两处若各写一套读法，「盘上读得出、脚本交进来的读不出」这类分叉就没人能查。
 * `permissions` 整格没写是 `DENY_ALL`（文档上写明的「没写就是不放行」），不记错。
 */
export function permissionsOf(value: unknown, where: string, log: Log): Permissions {
  if (value === undefined || value === null) return DENY_ALL;
  return permissionsIn(value, where, log);
}

/**
 * `function` 那一格：读得出就是一个子代理，读不出就是一条普通定义（`null`）。
 *
 * 三条判据，坏一条就整格当没有 —— 半份 `function`（有名字没有参数结构）造出来的工具模型调不动，
 * 而界面上它会显示成「有这个子代理」。函数名必须非空（它就是模型看到的工具名），`parameters`
 * 必须是一份对象（模型拿它拼调用参数）。
 *
 * 文本形态的 `parameters` 在这里也认：手写的 JSON 文件里两种都可能出现，而「写盘之前解析成对象」
 * 只约束经过 `config.agents.*` 的那条路。
 */
export function subAgentFunctionOf(
  value: unknown,
  where: string,
  log: Log,
): SubAgentFunction | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    log.warn(
      `Cannot read function of "${where}": it is not an object, so this definition is not a tool`,
    );
    return null;
  }
  const raw = asRecord(value);
  const name = textOf(raw.name);
  if (name === undefined || name === "") {
    log.warn(`Cannot read function of "${where}": it has no name, so this definition is not a tool`);
    return null;
  }

  let parameters: unknown = raw.parameters;
  if (typeof parameters === "string") {
    try {
      parameters = JSON.parse(parameters);
    } catch (cause) {
      log.warn(
        `Cannot read function.parameters of "${where}": it is not legal JSON (${describe(cause)}), so this definition is not a tool`,
      );
      return null;
    }
  }
  if (typeof parameters !== "object" || parameters === null || Array.isArray(parameters)) {
    log.warn(
      `Cannot read function.parameters of "${where}": it is not an object (it is a JSON Schema), so this definition is not a tool`,
    );
    return null;
  }

  return {
    name,
    // 描述缺省取空串：模型看到的就是空的一句，比编一句「这是一个工具」更诚实
    description: textOf(raw.description) ?? "",
    parameters: parameters as Record<string, unknown>,
  };
}

/** 一份定义文档里的模板；不是数组就当空的一份（调用方据此判「这条定义没有身份」） */
export function messagesOf(value: unknown): AgentNS.Message[] {
  return Array.isArray(value) ? (value as AgentNS.Message[]) : [];
}


function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
