import type { App } from "../../app/App.js";
import { StaticToolSource } from "../workspace/Sources.js";
import { createScheduleTools } from "./scheduleTools.js";

export type ScheduleSourceDeps = Pick<App, "schedules" | "sessions" | "agents">;

export class ScheduleSource extends StaticToolSource<ScheduleSourceDeps> {
  constructor(app: ScheduleSourceDeps) {
    super(
      {
        id: "schedules",
        requires: "schedules",
        create: (deps: ScheduleSourceDeps) => createScheduleTools(deps),
      },
      app,
    );
  }
}
