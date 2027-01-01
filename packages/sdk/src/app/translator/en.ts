import { zh } from "./zh.js";

// 过渡：调用点仍是中文源串（P1 才改成英文源串），这里由 zh 表反向给出中文源串对应的英文源。
export const en: Record<string, string> = Object.fromEntries(
  Object.entries(zh).map(([source, chinese]) => [chinese, source]),
);
