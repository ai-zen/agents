/**
 * 人可编辑的那几份文件读进来之后的取值口：文档是 `unknown`，谁用哪几格谁自己判是不是那个形状。
 * 不整份校验：多出来的格一律原样留着不解析，少了的格按缺省处理。
 */

/** 文档里当一个对象用；不是对象就给一个空对象，取它身上任何一格都是缺省 */
export function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

/** 同一格当一个数组用；不是数组就给空数组 */
export function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

/** 同一格当一个非空字符串用；不是字符串或是空串就是没给 */
export function textOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value === "" ? undefined : value;
}

/** 一句话说清一个来路不明的失败；不是 `Error` 时按字面转，日志里因此不会出现空白 */
export function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
