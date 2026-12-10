/** 项目域的过程与实现：入参与出参的形状只写在过程表上，别的层不另写一份校验。 */
import { z } from "zod";

import type { App } from "../app/App.js";
import { procedure, type HandlersOf } from "../api/Procedures.js";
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
    "workspace.ensure": ({ cwd, name }) => ({ workspace: app.workspaces.ensure(cwd, name) }),
  };
}
