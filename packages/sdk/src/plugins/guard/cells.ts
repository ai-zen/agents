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
  fileKey: "tokenThresholds.guard",
  fromFile: (value, where, log) => ({
    threshold: lineInFile(value, "tokenThresholds.guard", where, log, DEFAULT_GUARD_LINE),
  }),
  fold: (row) => ({ guardThreshold: guardLineOf(row) }),

  checkFile: (document, t) => {
    const id = textOf(document.id) ?? "";
    const thresholds = asRecord(document.tokenThresholds);
    const guard = thresholds.guard;
    if (typeof guard !== "number") {
      throw new HostError(
        "agent-thresholds-missing",
        t("助手定义「{id}」的防护阈值必须是数字：tokenThresholds.guard", { id }),
        { entity: "agentDefinition", agentDefinitionId: id },
      );
    }
    const handoff = thresholds.handoff;

    if (typeof handoff === "number" && handoff >= guard) {
      throw new HostError(
        "agent-thresholds-inverted",
        t(
          "助手定义「{id}」的交接阈值是 {handoff}，防护阈值是 {guard}：交接阈值必须低于防护阈值，否则请求被拦截后才能触发交接",
          { id, handoff, guard },
        ),
        { entity: "agentDefinition", agentDefinitionId: id, handoff, guard },
      );
    }
  },
};

declare module "../definitions/records.js" {
  interface DefinitionWireCells {
    readonly guardThreshold?: number;
  }
}
