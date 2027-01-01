import { z } from "zod";

import { asRecord, textOf } from "../../app/document.js";
import type { RowCells } from "../../app/Rows.js";
import { HostError } from "../../app/errors.js";
import { lineInFile } from "../handoff/line.js";

export const GUARD_EXT_KEY = "guard";

export const DEFAULT_GUARD_LINE = 800_000;

const guardLineSchema = z.object({ threshold: z.number() });

function guardLineOf(row: { readonly ext: Record<string, unknown> }): number {
  const read = guardLineSchema.safeParse(row.ext[GUARD_EXT_KEY]);
  return read.success ? read.data.threshold : DEFAULT_GUARD_LINE;
}

export const guardDefinitionCells: RowCells = {
  key: GUARD_EXT_KEY,
  fileKey: "token_thresholds.guard",
  fromFile: (value, where, log, t) => ({
    threshold: lineInFile(value, "token_thresholds.guard", where, log, DEFAULT_GUARD_LINE, t),
  }),
  fold: (row) => ({ guard_threshold: guardLineOf(row) }),

  checkFile: (document, t) => {
    const id = textOf(document.id) ?? "";
    const thresholds = asRecord(document.token_thresholds);
    const guard = thresholds.guard;
    if (typeof guard !== "number") {
      throw new HostError(
        "agent-thresholds-missing",
        t(
          'The guard threshold of agent definition "{id}" must be a number: token_thresholds.guard',
          { id },
        ),
        { entity: "agent", agent_id: id },
      );
    }
    const handoff = thresholds.handoff;

    if (typeof handoff === "number" && handoff >= guard) {
      throw new HostError(
        "agent-thresholds-inverted",
        t(
          'Agent definition "{id}" has a handoff threshold of {handoff} and a guard threshold of {guard}: the handoff threshold must be lower than the guard threshold, otherwise a handoff would only start after a request has been blocked',
          { id, handoff, guard },
        ),
        { entity: "agent", agent_id: id, handoff, guard },
      );
    }
  },
};

declare module "../agents/records.js" {
  interface DefinitionWireCells {
    readonly guard_threshold?: number;
  }
}
