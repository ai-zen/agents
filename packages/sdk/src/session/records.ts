/** 会话行的形状：身份、会话自身的事实，以及模块认领的那一格扩展。 */
import { z } from "zod";

/** 这个名字是从哪儿来的：占位名、自动起的、用户改的、交接存档 */
export const sessionNameSourceSchema = z.enum(["default", "auto", "user", "handoff"]);

/**
 * 一行会话：身份与会话自身的事实。时间一律是 epoch 毫秒。
 * 后半截（自动交接开关、两条阈值）不在这里：它们由模块认领，落在 ext 那一格。
 */
export const sessionRowSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  nameSource: sessionNameSourceSchema,
  pinned: z.boolean(),
  agentId: z.string(),
  /** null 表示这段会话当前指不到任何模型 */
  modelId: z.string().nullable(),
  /** null 表示跟随 AgentDefinition 的档位 */
  thinkingLevel: z.string().nullable(),
  /** 谁开的这段会话，null 表示用户建的 */
  lineage: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  /**
   * 模块的扩展格。一整袋 JSON，键由模块认领并归一；不装那个模块，它那几个键就不存在。
   * 这里会出什么错：谁都不许从这一袋里认自己没认领的键 —— 认错了，取消装那个模块时这格就没人清了。
   */
  ext: z.record(z.string(), z.unknown()),
});

/**
 * 线上的一条会话：行加上「此刻有没有活物」这一格。
 * `alive` 由活物表现算，不落库：落进库里的话，重启之后每一条都还是关着的那一个值。
 * 这里会出什么错：另写一份字段清单，行上加一格就要改两处，漏改的那一处让新的一格静默地过不了网。
 */
export const sessionViewSchema = sessionRowSchema.extend({ alive: z.boolean() });

export type SessionNameSource = z.infer<typeof sessionNameSourceSchema>;
export type SessionRow = z.infer<typeof sessionRowSchema>;
export type SessionView = z.infer<typeof sessionViewSchema>;
