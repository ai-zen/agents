/** 项目域的过程与实现：入参与出参的形状只写在过程表上，别的层不另写一份校验。 */
import { statSync } from "node:fs";
import { resolve } from "node:path";

import { z } from "zod";

import type { App } from "../app/App.js";
import { procedure, type HandlersOf } from "../api/Procedures.js";
import { HostError } from "../shared/hostError.js";
import { workspaceRowSchema } from "./records.js";

/** 入参里没有 id：id 由宿主编，线上带一个进来就能覆盖别人的行 */
export const workspaceProcedures = {
  "workspace.list": procedure({
    kind: "query",
    input: z.void(),
    output: z.array(workspaceRowSchema),
  }),
  "workspace.ensure": procedure({
    kind: "mutation",
    input: z.object({ cwd: z.string().min(1), name: z.string().min(1).optional() }),
    output: z.object({ workspace: workspaceRowSchema }),
  }),
} as const;

export function workspaceHandlers(app: App): HandlersOf<typeof workspaceProcedures> {
  return {
    "workspace.list": () => app.workspaces.list(),

    /**
     * 认目录之前先看这个路径落在什么上面。
     * 这里会出什么错：路径不存在、或者是一个文件，同样能建出一行；客户端拿着这一行的 cwd 去起
     * 执行，失败句子说的是「找不到目录」，与真正的原因（交上来的路径本身就不对）隔了一层。
     */
    "workspace.ensure": ({ cwd, name }) => {
      const absolute = resolve(cwd);
      const stat = statSync(absolute, { throwIfNoEntry: false });
      if (stat === undefined || !stat.isDirectory()) {
        throw new HostError(
          "invalid-params",
          "cwd-not-directory",
          `Cannot ensure workspace: "${absolute}" is not an existing directory`,
          { field: "cwd", value: cwd },
        );
      }
      return { workspace: app.workspaces.ensure(absolute, name) };
    },
  };
}
