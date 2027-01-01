import { z } from "zod";

import { asRecord, textOf } from "../../app/document.js";
import type { RowCells } from "../../app/Rows.js";
import { HostError } from "../../app/errors.js";
import { lineInFile } from "./line.js";

export const HANDOFF_EXT_KEY = "handoff";

export const autoHandoffSchema = z.enum(["off", "on", "smart"]);

export type AutoHandoff = z.infer<typeof autoHandoffSchema>;

export const handoffCellsSchema = z.object({
  auto_handoff: autoHandoffSchema,
  handoff_threshold: z.number().nullable(),
  guard_threshold: z.number().nullable(),
});

export type HandoffCells = z.infer<typeof handoffCellsSchema>;

export const DEFAULT_HANDOFF_CELLS: HandoffCells = {
  auto_handoff: "smart",
  handoff_threshold: null,
  guard_threshold: null,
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
    auto_handoff: read.data.auto_handoff ?? DEFAULT_HANDOFF_CELLS.auto_handoff,
    handoff_threshold: read.data.handoff_threshold ?? null,
    guard_threshold: read.data.guard_threshold ?? null,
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
    auto_handoff: lineage === null ? "off" : DEFAULT_HANDOFF_CELLS.auto_handoff,
    handoff_threshold: null,
    guard_threshold: null,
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
  fileKey: "token_thresholds.handoff",
  fromFile: (value, where, log, t) => ({
    threshold: lineInFile(value, "token_thresholds.handoff", where, log, DEFAULT_HANDOFF_LINE, t),
  }),
  fold: (row) => ({ handoff_threshold: handoffLineOf(row) }),

  checkFile: (document, t) => {
    const id = textOf(document.id) ?? "";
    const written = asRecord(document.token_thresholds).handoff;
    if (typeof written !== "number") {
      throw new HostError(
        "agent-thresholds-missing",
        t(
          'The handoff threshold of agent definition "{id}" must be a number: token_thresholds.handoff',
          { id },
        ),
        { entity: "agent", agent_id: id },
      );
    }
  },
};

declare module "../session/records.js" {
  interface SessionWireCells extends HandoffCells {}
}

declare module "../agents/records.js" {
  interface DefinitionWireCells {
    readonly handoff_threshold?: number;
  }
}
