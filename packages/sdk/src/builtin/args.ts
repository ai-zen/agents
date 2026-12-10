/**
 * 工具参数的取值口：模型给的是一个任意 JSON 值，形状由每把工具自己判。
 *
 * 判不过时交回的是一句话而不是异常：异常也会被内核折成一条工具结果，但那一句的前缀是「宿主调不动
 * 这把工具」，读起来像宿主坏了；真正该说的是「这个参数给法不对，换一种再试」。
 */

/** 参数当成对象用；不是对象就交回一句能读懂的话 */
export function objectArg(input: unknown): Record<string, unknown> | string {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return `The arguments must be a JSON object, got ${kindOf(input)}`;
  }
  return input as Record<string, unknown>;
}

/** 取一格字符串；不是字符串就是没给（空串仍然算给了） */
export function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" ? value : undefined;
}

/** 取一格正数；`null`、缺格、非数字、非正数都算没给 */
export function positiveArg(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** 取一格数；`null`、缺格、非数字都算没给（零与负数算给了，由调用方自己判） */
export function numberArg(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** 一个来路不明的值是个什么东西：这一句要进模型看得见的正文 */
function kindOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  return `a ${typeof value}`;
}
