import { staticToolSource, type Source } from "../workspace/Sources.js";
import { AsyncCancelTool } from "./AsyncCancelTool.js";
import { AsyncExecTool } from "./AsyncExecTool.js";
import type { AsyncTasks } from "./AsyncTasks.js";

export function asyncTaskSource(tasks: AsyncTasks): Source {
  return staticToolSource(
    {
      id: "async-tasks",
      requires: "asyncTasks",
      create: (app: AsyncTasks) => [new AsyncExecTool(app), new AsyncCancelTool(app)],
    },
    tasks,
  );
}
