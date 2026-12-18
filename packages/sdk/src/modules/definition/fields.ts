/**
 * 一份定义文档里那几格怎么读：三维权限、消息模板、以及「哪几格是定义自己认的」。
 *
 * 读的人是 `Definitions`（数据根下 `agents/` 那一份目录，运行期与编辑器的读者）。两处各写一套读法，
 * 「盘上读得出、项目里读不出」这类分叉就没人能查，所以折法只在这里。
 *
 * 折出来的都是**值**，不是「盘上写了什么」：坏的那一格退回缺省并记一句，不让一行写错的配置把整台
 * 宿主拖住。退回哪个缺省是有讲究的，逐格写在各自的注释里。
 *
 * 两条用量阈值不在这一份里：它们是模块的扩展格（`TRD.md` §4.2），从文件里读哪一个键、缺了算谁的
 * 缺省，都由认领它的模块说（`plugins/handoff/cells.ts` 与 `plugins/guard/cells.ts`）。这里记下它为什么
 * 不在：核心一旦自己读那一格，不装那个模块的宿主也还认得它。
 *
 * 这一份文件谁也认不得的格（`reportUnknownFields`）也在这里：定义文件有几个读者，它们对「哪一格
 * 是未知格」必须给出同一个答案。
 */
import type { AgentNS } from "@ai-zen/agents-core";

import { asRecord, textOf } from "../../app/document.js";
import type { Log } from "../../app/ports.js";
import type { RowCells } from "../../app/Rows.js";
import { DENY_ALL, type Permissions, permissionsIn } from "./Permissions.js";

/**
 * 定义文件里核心自己认得的那几格：读的（`id` / `modelId` / `permissions` / `messages`）、写进去的
 *（`custom` 与两个时间戳）、这一代的印记（`version`）、编辑器看得到的那两个名字格。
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
  "custom",
  "createdAt",
  "updatedAt",
  "version",
] as const;

/**
 * 这一份文件里谁也不认的那几格：不删、不改写，但点名一句（`TRD.md` §4.3 末句那一口径；设置的未知键
 * 同一条，`settings/Settings.ts` 的 `reportUnknown`）。
 *
 * 助手定义 `agents/<id>.json` 与项目层那几份的读者共用它（`definition/Definitions.ts`）—— 同一个文件
 * 有几个读者，各写一遍就会对同一个键给出两个答案。
 *
 * 认的是 {@link DEFINITION_FIELDS} 与认领方那几格（`fileKey` 点上那一段）。认领表里没装的模块，它
 * 那一格这里也不认 —— 那正是 §4.2「不装哪个模块、它那几格就不存在」在文件上的样子。
 *
 * 同一个文件的同一个格只说一次：读者是重读的（定义表那一边 `refresh()` 在每一次会话唤醒时读同一个
 * 文件），每趟说一句就等于没有（§18.3「一句刷满屏」）。那一格从文件里没了就把它忘掉，之后再加回来会
 * 再说一次。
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
 * 定义上那一格：折成三维各一格（`permissionsIn`，两种旧写法都认、逐维折、逐维报错）。
 *
 * 折法只写在 `Permissions.ts` 那一处：盘上这份由这里折，直接调装配的调用方由 `Assembly` 那一头
 * 折同一份代码 —— 两处若各写一套读法，「盘上读得出、脚本交进来的读不出」这类分叉就没人能查。
 * `permissions` 整格没写是 `DENY_ALL`（文档上写明的「没写就是不放行」），不记错。
 */
export function permissionsOf(value: unknown, where: string, log: Log): Permissions {
  if (value === undefined || value === null) return DENY_ALL;
  return permissionsIn(value, where, log);
}

/** 一份定义文档里的模板；不是数组就当空的一份（调用方据此判「这条定义没有身份」） */
export function messagesOf(value: unknown): AgentNS.Message[] {
  return Array.isArray(value) ? (value as AgentNS.Message[]) : [];
}


function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
