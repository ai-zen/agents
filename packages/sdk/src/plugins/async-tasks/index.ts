import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { AsyncTasks } from "./AsyncTasks.js";
import { asyncTaskSource } from "./AsyncTaskSource.js";

export const asyncTasks: Plugin = {
  id: "async-tasks",
  install(app: App): void {
    const tasks = new AsyncTasks(app);
    app.provide("tasks", () => tasks);
    app.sources.register(asyncTaskSource(tasks));
  },
};
