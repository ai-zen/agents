/**
 * 权限那一套：定义上写的那两列、装配结果里交回的那一份，用的是同一套形状。
 *
 * 四维各是一个名字数组；`*` 表示这一维全部。定义上 `allow` 与 `deny` 二选一，两列同现是错文档，
 * 那一格缺席等于一个都不放行（`DENY_ALL`）。
 * 这里会出什么错：缺席时当成全部放行，一份没写权限的定义会把宿主上所有能力都摊给模型。
 */
import { z } from "zod";

/** 权限那四维。装配结果、拒绝理由里的 `dimension` 也是这四个名字 */
export const dimensionSchema = z.enum(["tools", "skills", "subagents", "mcps"]);

export type Dimension = z.infer<typeof dimensionSchema>;

/** 四维各一份名字数组；缺的那一维是空数组（一个都不放行） */
export type PermissionNames = Readonly<Record<Dimension, readonly string[]>>;

/** 定义上那一格：只可能是这两列之一 */
export type Permissions = { readonly allow: PermissionNames } | { readonly deny: PermissionNames };

/** 缺席等于一个都不放行：四维都是空名单的一份 */
export const DENY_ALL: Permissions = {
  allow: { tools: [], skills: [], subagents: [], mcps: [] },
};

/** 名字在不在名单里：`*` 是这一维全部 */
function listed(names: readonly string[], name: string): boolean {
  return names.includes("*") || names.includes(name);
}

/**
 * 这一份权限对某个名字怎么判：放行给 `undefined`，不放行给那一句判词。
 * `allow` 那一列的拒因是 `not-allowed`，`deny` 那一列是 `denied` —— 两种说法不一样：
 * 前者是「名单里没写」，后者是「名单里明写了不许」，客户端要分开讲。
 */
export function verdictOf(
  permissions: Permissions,
  dimension: Dimension,
  name: string,
): "not-allowed" | "denied" | undefined {
  if ("allow" in permissions) {
    return listed(permissions.allow[dimension], name) ? undefined : "not-allowed";
  }
  return listed(permissions.deny[dimension], name) ? "denied" : undefined;
}
