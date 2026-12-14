/**
 * 权限那一套：定义上写的那一份形状、盘上那一格读成这一份的折法、以及「这个名字在这一维放不放行」。
 *
 * 四维（`tools` / `skills` / `subagents` / `mcps`）**各判各的**：每一维自己一格，每格只可能是
 * `{ allow: [...] }` 或 `{ deny: [...] }` 之一。所以「`tools` 全放行 + `subagents` 只禁一个名字」
 * 这种定义写得出来、也判得对 —— 旧版就是这一种，判在
 * `reference/agents/packages/sdk/src/scope/PermissionEvaluator.ts:12-17`（`matchPermission` 逐维取
 * 那一维的策略：`allow` 那一列里有 `*` 或这个名字就放行，`deny` 那一列里有就拒），
 * 取哪一格在 `:43-49`（`filterDimension`：那一维没写 = `DENY_ALL` = `{ deny: ["*"] }`，见 `:10`）。
 * 出厂那份「四维各一格」的实际形状与子代理那一份 `subagents: { deny: ["*"] }` 在
 * `reference/agents/packages/sdk/src/config/constants.ts:30-35`、`:55-60`。
 *
 * 一格缺席（那一维没写）等于**那一维**一个都不放行（`{ allow: [] }`，见 `DENY_ALL`）。
 * 这里会出什么错：把整份权限压成「一个方向」，四维就只能同进同退 —— 一份「工具全开、子代理只禁一个」
 * 的定义会读成整份全拒（`DENY_ALL` 加一句 stderr），用户看见的是「我的助手突然什么都不能用」，
 * 而文件本身一个字没写错。
 */
import { z } from "zod";

import { asArray, asRecord } from "../app/document.js";
import type { Log } from "../app/ports.js";

/** 权限那四维。装配结果、拒绝理由里的 `dimension` 也是这四个名字 */
export const dimensionSchema = z.enum(["tools", "skills", "subagents", "mcps"]);

export type Dimension = z.infer<typeof dimensionSchema>;

/** 四维各一份名字数组：旧版顶层那一列（`{ allow: 四维 }`）、装配结果交回的那一份，都是这个形状 */
export type PermissionNames = Readonly<Record<Dimension, readonly string[]>>;

/**
 * 一维的那一格：`allow` 与 `deny` 二选一。两列同现是错文档 —— 读的那一处（`permissionsIn`）按
 * **那一维**全拒处理，不连坐其余三维。`*` 表示这一维全部。
 */
export type DimensionRule =
  { readonly allow: readonly string[] } | { readonly deny: readonly string[] };

/** 定义上那一份权限：四维各一格，各判各的 */
export type Permissions = Readonly<Record<Dimension, DimensionRule>>;

/** 四维的名字与次序只在 schema 里写一次 */
const DIMENSIONS = dimensionSchema.options;

/**
 * 缺席等于一个都不放行：四维都是 `{ allow: [] }`。
 * 它与「旧版那一维没写」是同一件事（旧版 `PermissionEvaluator` 的 `DENY_ALL = { deny: ["*"] }`，
 * 空 allow 与它是同一个意思），所以缺席这一条不比从前松一格。
 */
export const DENY_ALL: Permissions = {
  tools: { allow: [] },
  skills: { allow: [] },
  subagents: { allow: [] },
  mcps: { allow: [] },
};

/** 名字在不在名单里：`*` 是这一维全部 */
function listed(names: readonly string[], name: string): boolean {
  return names.includes("*") || names.includes(name);
}

/**
 * 这个名字在这一维怎么判：放行给 `undefined`，不放行给那一句判词。**只看这一维那一格**，
 * 别的三维写的是什么与它无关（混用方向不是错）。
 * `allow` 那一格的拒因是 `not-allowed`，`deny` 那一格是 `denied` —— 两种说法不一样：
 * 前者是「名单里没写」，后者是「名单里明写了不许」，客户端要分开讲（`link/coreProcedures.ts:33`）。
 *
 * 那一格缺席（形状认不出、或者根本不是 `Permissions` 这个形状的调用方交进来的）按 `{ allow: [] }`
 * 判：缺席是一个都不放行，这条不因为读法而松。
 */
export function verdictOf(
  permissions: Permissions,
  dimension: Dimension,
  name: string,
): "not-allowed" | "denied" | undefined {
  const rule = permissions[dimension] ?? DENY_ALL[dimension];
  if ("allow" in rule) {
    return listed(rule.allow, name) ? undefined : "not-allowed";
  }
  return listed(rule.deny, name) ? "denied" : undefined;
}

/**
 * 盘上那一格 `permissions` 折成四维各一格。两种写法都认，**逐维折、逐维报错**：
 *
 * 1. **四维各一格**（旧版主写法，`agents/*.json` 一直是这一种，出厂清单也照这一种写）：每一维
 *    取它自己那一格 —— `allow` 就 `{ allow }`、`deny` 就 `{ deny }`，**不因为四维混用方向就整份全拒**。
 *    这才是这一片存在的理由：`{ tools: { allow: ["*"] }, subagents: { deny: ["rm"] } }` 读出来
 *    四维各判各的。
 * 2. **顶层一列**（本仓前几版的写法）：`{ allow: { 四维 } }` 或 `{ deny: { 四维 } }` —— 逐维铺成同一
 *    方向。顶层 `deny` 里没写的那一维是 `{ deny: [] }`（什么都不禁），与那份文档原来的读法一致。
 *
 * 某维一格都没写 / 一格两列同现 / 一格既没 allow 也没 deny：**那一维** `{ allow: [] }` 并记一句，
 * 其余三维照读（一格坏不连坐）。整份认不出（不是对象、顶层两列同现）才四维全 `{ allow: [] }`，
 * 也记一句 —— 一份读不懂的权限不许静默地变成一次放行，也不许静默地什么都没有。
 * `value === undefined`（`permissions` 整格没写）是文档上写明的「没写就是不放行」，不记错。
 *
 * 这里会出什么错：一格写坏就把整份作废 —— 用户只改了一格，另外三维跟着静默失效，且界面上看不出
 * 是哪一格的事。
 */
export function permissionsIn(value: unknown, where: string, log: Log): Permissions {
  const given = asRecord(value);
  const topAllow = given.allow === undefined ? undefined : asRecord(given.allow);
  const topDeny = given.deny === undefined ? undefined : asRecord(given.deny);

  // 顶层两列同现：整份没有一对一的读法（同一维既「只写了的才放行」又「写了的才不放行」）
  if (topAllow !== undefined && topDeny !== undefined) {
    log.warn(
      `Cannot read the permissions of "${where}": allow and deny are both present at the top level, nothing is allowed`,
    );
    return DENY_ALL;
  }

  const rules = {} as Record<Dimension, DimensionRule>;
  let cells = 0;

  for (const dimension of DIMENSIONS) {
    const cell = given[dimension];
    if (cell !== undefined) {
      cells += 1;
      const raw = asRecord(cell);
      const allow = raw.allow === undefined ? undefined : namesIn(raw.allow);
      const deny = raw.deny === undefined ? undefined : namesIn(raw.deny);
      if ((allow === undefined) === (deny === undefined)) {
        log.warn(
          `Cannot read permissions.${dimension} of "${where}": exactly one of { allow } or { deny } is required, nothing is allowed in that dimension`,
        );
        rules[dimension] = { allow: [] };
      } else if (allow !== undefined) {
        rules[dimension] = { allow };
      } else {
        rules[dimension] = { deny: deny === undefined ? [] : deny };
      }
      continue;
    }
    // 这一维没格子：顶层那一列铺下来；顶层也没有，就是这一维一格都没写 —— 什么都不放行
    if (topAllow !== undefined) {
      rules[dimension] = { allow: namesIn(topAllow[dimension]) };
    } else if (topDeny !== undefined) {
      rules[dimension] = { deny: namesIn(topDeny[dimension]) };
    } else {
      rules[dimension] = { allow: [] };
    }
  }

  if (cells === 0 && topAllow === undefined && topDeny === undefined && value !== undefined) {
    log.warn(
      `Cannot read the permissions of "${where}": neither a cell per dimension nor a top-level allow/deny, nothing is allowed`,
    );
  }
  return rules;
}

/** 一格的名单：只认非空字符串，其余（缺、不是数组、坏项）都当没写 */
function namesIn(value: unknown): readonly string[] {
  return asArray(value).filter((name): name is string => typeof name === "string" && name !== "");
}
