/**
 * 定义行的形状：核心那三格（`id`、绑的模型、四维权限）与模块认领的那一袋扩展（`ext`）。
 *
 * `TRD.md` §4.2 说 `AgentDefinition` 与 `SessionRow` 同理：核心格是真列，两条用量阈值是扩展、由
 * 模块声明，不装哪个模块它那几格就不存在。这一份就是那句话在代码里的样子 —— 与 `session/records.ts`
 * 同形，差别只在底子：会话那几格住在库里，定义这一行的底子是一份人可编辑的文件（`agents/<id>.json`），
 * 所以 `ext` 那一袋多一步「从文件里读」（{@link definitionExtOf}），而读法由认领方给。
 *
 * 为什么 `ext` 也跟着抬到顶格（{@link agentDefinitionWireRowOf} 那一份里仍然留着它）：这里的读者是
 * 运行期那几处（硬线、阈值折法）与定义表自己，它们要的是**名字**（`handoffThreshold` 这类），不是
 * 一袋 JSON。抬上去之后，认了哪几格只有认领方知道，核心只说「抬上来的是认领的那几格」。
 */
import { foldRowCells, type RowCells } from "../../app/Rows.js";
import type { Log } from "../../app/ports.js";
import type { Permissions } from "./Permissions.js";

/**
 * 一行定义：身份、绑的模型、四维权限，外加那一袋模块认领的扩展。
 *
 * `modelId` 为 `null` 表示这一条定义没有绑定模型，解析往下一级（全局默认）走。
 * `permissions` 没写就是 `DENY_ALL`（一个都不放行）—— 那一格是核心的，折法在 `Permissions.ts`。
 */
export interface AgentDefinitionRow {
  readonly id: string;
  readonly modelId: string | null;
  readonly permissions: Permissions;
  /**
   * 模块的扩展格。一整袋 JSON，键由模块认领并归一；不装那个模块，它那几个键就不存在。
   * 这里会出什么错：谁都不许从这一袋里认自己没认领的键 —— 认错了，取消装那个模块时这格就没人清了。
   */
  readonly ext: Record<string, unknown>;
}

/**
 * 模块认领的那几格在**类型上**的那一半：这里是一个空接口，认领方用 `declare module` 合并进来
 * （`plugins/handoff/cells.ts` 与 `plugins/guard/cells.ts` 各合进自己那一条线）。
 *
 * 为什么用声明合并：那两格必须留在类型里（硬线那几处要读 `guardThreshold`），而核心文件又不许
 * import 任何模块（§9 末句）—— 合并是这两条同时成立的唯一写法，与 `SessionWireCells` 同一手。
 *
 * 格子的类型写着 `number | undefined`：`undefined` 是「认领它的模块没装，所以行上没有这一格」
 * （§4.2 末句）。写成必在的数字就等于允许某一处读出一个不存在的数去判线。
 */
export interface DefinitionWireCells {}

/** 这一条定义折出来的那一份（{@link AgentDefinitionRow} + 模块抬上来的那几格） */
export type AgentDefinition = AgentDefinitionRow & DefinitionWireCells;

/**
 * 从一份文件里读出一整袋扩展格：对每一格认领，按它自己声明的 `fileKey` 取文件里那一格，交给它的
 * `fromFile` 归一。
 *
 * 为什么由核心做这一趟循环：认领表只有一张（`app.rows`），两处读定义文件的人（定义表与子代理那一域）
 * 若各写一遍「按认领读文件」，两份读法迟早对同一份文件给出两个答案。
 *
 * 不填 `fileKey` 的认领（只认会话行的那几格）在这里跳过：会话行没有文件，它那一袋由建行那一处写。
 */
export function definitionExtOf(
  document: Record<string, unknown>,
  claims: readonly RowCells[],
  where: string,
  log: Log,
): Record<string, unknown> {
  const ext: Record<string, unknown> = {};
  for (const cells of claims) {
    if (cells.fileKey === undefined || cells.fromFile === undefined) continue;
    ext[cells.key] = cells.fromFile(valueAt(document, cells.fileKey), where, log);
  }
  return ext;
}

/**
 * 行过线（交给读者）之前把模块认领的那几格抬到顶格：行本身那份 `ext` 不动，只换交出去的那一份。
 * 没装那个模块，这里就没有那一格 —— 与 §4.2 是同一句话。
 */
export function agentDefinitionWireRowOf(
  claims: readonly RowCells[],
  row: AgentDefinitionRow,
): AgentDefinition {
  return foldRowCells(claims, row) as unknown as AgentDefinition;
}

/**
 * 点分路径取文件里的一格：`a.b` 就是 `{ "a": { "b": … } }`。路上一格不是对象（没写、写成了字符串）
 * 就当没有这一格 —— 缺了由认领方处置，这里不替它编一个值。
 */
function valueAt(document: Record<string, unknown>, path: string): unknown {
  let value: unknown = document;
  for (const name of path.split(".")) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    value = (value as Record<string, unknown>)[name];
  }
  return value;
}
