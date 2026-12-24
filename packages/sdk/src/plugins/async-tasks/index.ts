import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { AsyncTasks } from "./AsyncTasks.js";
import { asyncTaskSource } from "./AsyncTaskSource.js";

export class AsyncTasksPlugin implements Plugin {
  readonly id = "async-tasks";

  install(app: App): void {
    const tasks = new AsyncTasks(app);
    app.asyncTasks = tasks;
    app.sources.register(asyncTaskSource(tasks));
  }
}
