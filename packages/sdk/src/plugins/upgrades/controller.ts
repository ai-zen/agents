import { z } from "zod";

import { mutation, type Controller } from "../../app/controller.js";
import type { Upgrades } from "./Upgrades.js";

export const upgradesController = {
  "host.upgrade": mutation(
    z.object({ version: z.string().min(1) }),
    z.object({ version: z.string(), restarting: z.literal(true) }),
    ({ version }, { app }) => serviceOf(app).upgrade(version),
  ),
} as const satisfies Controller;

function serviceOf(app: import("../../app/App.js").App): Upgrades {
  const service = app.module<Upgrades>("upgrades");
  if (service === undefined) throw new Error("upgrades 插件还没装：取不到它的服务");
  return service;
}
