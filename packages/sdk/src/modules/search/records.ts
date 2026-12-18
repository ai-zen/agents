/**
 * 搜索域过线的那两条形状：命中一条消息、以及「搜哪一段」的那几档。
 * 形状照旧版（`reference/agents/packages/host/src/modules/search/types.ts:15-21`、
 * `modules/api/search.ts:14-38`），本仓没有增删一格。
 */
import type { AgentNS } from "@ai-zen/agents-core";
import { z } from "zod";

import { borrowedSchema } from "../../link/Procedures.js";

/**
 * 消息搜索的范围：一段会话内 / 一个项目下 / 什么都不给（全库）。
 *
 * 做成联合而不是两个可选字段：两个都省略在类型上就分不出「只要这一段」与「全库」，
 * 而全库搜索得由调用方明确写出来。
 */
export type MessageSearchScope = { sessionId: string } | { workspaceId: string } | undefined;

/**
 * 命中一条消息：哪一段、那一段叫什么、命中位置附近的一小段正文，以及那一条消息本身。
 *
 * `message` 那一格用 `borrowedSchema`：它的形状只有 core 那一处，在这里再抄一份 zod 就是第二份
 * 形状，抄漏一格不会报错，只会在客户端安静地少一个字段。
 */
export const searchHitSchema = z.object({
  messageId: z.string(),
  sessionId: z.string(),
  sessionName: z.string(),
  snippet: z.string(),
  message: borrowedSchema<AgentNS.Message>(),
});

/** 命中项。由上面那份 schema 推出：线上那一份与存储交回的那一份是同一个形状，不另写一个接口 */
export type SearchHit = z.infer<typeof searchHitSchema>;
