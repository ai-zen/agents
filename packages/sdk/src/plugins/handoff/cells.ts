import { z } from "zod";

import { asRecord, textOf } from "../../app/document.js";
import type { RowCells } from "../../app/Rows.js";
import { HostError } from "../../link/hostError.js";
import { lineInFile } from "./line.js";

export const HANDOFF_EXT_KEY = "handoff";

export const handoffCellsSchema = z.object({
  autoHandoff: z.boolean(),
  handoffThreshold: z.number().nullable(),
  guardThreshold: z.number().nullable(),
});

export type HandoffCells = z.infer<typeof handoffCellsSchema>;

export const DEFAULT_HANDOFF_CELLS: HandoffCells = {
  autoHandoff: false,
  handoffThreshold: null,
  guardThreshold: null,
};

export interface ExtBag {
  readonly ext: Record<string, unknown>;
}

export function handoffCellsOf(row: ExtBag | undefined): HandoffCells {
  const bag = row?.ext[HANDOFF_EXT_KEY];
  if (typeof bag !== "object" || bag === null || Array.isArray(bag)) return DEFAULT_HANDOFF_CELLS;

  const read = handoffCellsSchema.partial().safeParse(bag);
  if (!read.success) return DEFAULT_HANDOFF_CELLS;

  return {
    autoHandoff: read.data.autoHandoff ?? DEFAULT_HANDOFF_CELLS.autoHandoff,
    handoffThreshold: read.data.handoffThreshold ?? null,
    guardThreshold: read.data.guardThreshold ?? null,
  };
}

export function extWithHandoff(
  ext: Record<string, unknown>,
  changes: Partial<HandoffCells>,
): Record<string, unknown> {
  return {
    ...ext,
    [HANDOFF_EXT_KEY]: { ...handoffCellsOf({ ext }), ...changes },
  };
}

export const handoffRowCells: RowCells = {
  key: HANDOFF_EXT_KEY,
  fold: (row) => handoffCellsOf(row),

  defaults: ({ lineage }) => ({
    autoHandoff: lineage !== null,
    handoffThreshold: null,
    guardThreshold: null,
  }),
};

export const DEFAULT_HANDOFF_LINE = 400_000;

const handoffLineSchema = z.object({ threshold: z.number() });

function handoffLineOf(row: { readonly ext: Record<string, unknown> }): number {
  const read = handoffLineSchema.safeParse(row.ext[HANDOFF_EXT_KEY]);
  return read.success ? read.data.threshold : DEFAULT_HANDOFF_LINE;
}

export const handoffDefinitionCells: RowCells = {
  key: HANDOFF_EXT_KEY,
  fileKey: "tokenThresholds.handoff",
  fromFile: (value, where, log) => ({
    threshold: lineInFile(value, "tokenThresholds.handoff", where, log, DEFAULT_HANDOFF_LINE),
  }),
  fold: (row) => ({ handoffThreshold: handoffLineOf(row) }),

  checkFile: (document) => {
    const id = textOf(document.id) ?? "";
    const written = asRecord(document.tokenThresholds).handoff;
    if (typeof written !== "number") {
      throw new HostError(
        "invalid-params",
        "agent-thresholds-missing",
        `助手定义「${id}」的交接阈值得是数字：tokenThresholds.handoff`,
        { entity: "agentDefinition", agentDefinitionId: id },
      );
    }
  },
};

declare module "../../modules/session/records.js" {
  interface SessionWireCells extends HandoffCells {}
}

declare module "../../modules/definition/records.js" {
  interface DefinitionWireCells {
    readonly handoffThreshold?: number;
  }
}
