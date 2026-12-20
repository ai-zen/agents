import { z } from "zod";

import type { App } from "../app/App.js";
import { procedure, type HandlersOf } from "../link/Procedures.js";

const pluginRowSchema = z.object({
  id: z.string(),
  origin: z.enum(["factory", "user"]),
  enabled: z.boolean(),
  state: z.enum(["installed", "disabled", "failed"]),
  reason: z.string().optional(),
});

const pluginsResult = z.object({
  plugins: z.array(pluginRowSchema),

  stateError: z.string().optional(),
});

export const pluginsProcedures = {
  "plugins.list": procedure({ kind: "query", input: z.void(), output: pluginsResult }),

  "plugins.setEnabled": procedure({
    kind: "mutation",
    input: z.object({ id: z.string().min(1), enabled: z.boolean() }),
    output: pluginsResult,
  }),
} as const;

export function pluginsHandlers(app: App): HandlersOf<typeof pluginsProcedures> {
  return {
    "plugins.list": () => app.plugins.listing(),

    "plugins.setEnabled": async ({ id, enabled }) => {
      await app.plugins.setEnabled(id, enabled);
      return app.plugins.listing();
    },
  };
}
