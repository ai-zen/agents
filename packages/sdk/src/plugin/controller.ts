import { z } from "zod";

import { mutation, query, type Controller } from "../app/controller.js";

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

export const pluginsController = {
  "plugins.list": query(z.void(), pluginsResult, (_input, { app }) => app.plugins.listing()),
  "plugins.setEnabled": mutation(
    z.object({ id: z.string().min(1), enabled: z.boolean() }),
    pluginsResult,
    async ({ id, enabled }, { app }) => {
      await app.plugins.setEnabled(id, enabled);
      return app.plugins.listing();
    },
  ),
} as const satisfies Controller;
