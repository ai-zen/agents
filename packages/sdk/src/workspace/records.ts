/** 项目行的形状：一行就是一个工作目录与它的身份。 */
import { z } from "zod";

/** 一行项目过线的那一份：一个工作目录与它的身份。时间一律 epoch 毫秒 */
export const workspaceRowSchema = z.object({
  id: z.string(),
  /** 归一化之后的绝对路径。没有修改入口：换地方就是另一个项目 */
  cwd: z.string(),
  /** 建行时是创建时刻那串毫秒；人改过之后不再自动改它 */
  name: z.string(),
  createdAt: z.number(),
});

export type WorkspaceRow = z.infer<typeof workspaceRowSchema>;
