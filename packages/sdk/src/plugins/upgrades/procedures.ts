import { z } from "zod";

import { type HandlersOf, procedure, type ProcedureTable } from "../../link/Procedures.js";
import type { Upgrades } from "./Upgrades.js";

export const upgradesProcedures = {
  "host.upgrade": procedure({
    kind: "mutation",
    input: z.object({ version: z.string().min(1) }),
    output: z.object({ version: z.string(), restarting: z.literal(true) }),
  }),
} as const satisfies ProcedureTable;

export function upgradesHandlers(upgrades: Upgrades): HandlersOf<typeof upgradesProcedures> {
  return {
    "host.upgrade": ({ version }) => upgrades.upgrade(version),
  };
}
