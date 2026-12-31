import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { keepAwakeSetting } from "./KeepAwake.js";
import { scheduleRoutes } from "../trpc/routes/schedule.js";
import { Schedules } from "./Schedules.js";
import { ScheduleSource } from "./ScheduleSource.js";

export { Schedules, nextRunAfter, defaultTimezone, SCHEDULE_SOURCE_LABEL } from "./Schedules.js";
export type {
  CreateScheduleInput,
  SchedulesDeps,
  ScheduleChangedAction,
  UpdateScheduleInput,
} from "./Schedules.js";
export { nextCronTime, parseCron, validateTimezone } from "./cron.js";
export type { CronSpec } from "./cron.js";
export {
  scheduleMissedSchema,
  scheduleRowSchema,
  scheduleRuleInputSchema,
  scheduleRuleSchema,
  scheduleStatusSchema,
  scheduleTargetSchema,
} from "./records.js";
export type {
  ScheduleMissed,
  ScheduleRow,
  ScheduleRule,
  ScheduleRuleInput,
  ScheduleStatus,
  ScheduleTarget,
} from "./records.js";
export {
  SCHEDULE_CREATE_TOOL,
  SCHEDULE_DELETE_TOOL,
  SCHEDULE_LIST_TOOL,
  SCHEDULE_UPDATE_TOOL,
} from "./names.js";
export { createScheduleTools } from "./scheduleTools.js";
export type { ScheduleToolsDeps } from "./scheduleTools.js";
export { ScheduleSource } from "./ScheduleSource.js";
export type { ScheduleSourceDeps } from "./ScheduleSource.js";
export { scheduleRoutes } from "../trpc/routes/schedule.js";

export class SchedulesPlugin implements Plugin {
  readonly id = "schedules";
  readonly needs = ["sessions", "workspaces", "agents", "settings"] as const;

  install(app: App): void {
    app.settings.register(keepAwakeSetting);
    const schedules = new Schedules(app);
    app.schedules = schedules;
    app.sources.register(new ScheduleSource(app));
    app.routes.push(scheduleRoutes);
    schedules.start();
  }

  uninstall(app: App): void {
    app.schedules?.dispose();
  }
}
