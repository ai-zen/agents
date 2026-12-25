import { z } from "zod";

import { foldRowCells, type RowCells } from "../../app/Rows.js";
import type { Session } from "./Session.js";

export const sessionNameSourceSchema = z.enum(["default", "auto", "user", "handoff"]);

export const sessionRowSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  nameSource: sessionNameSourceSchema,
  pinned: z.boolean(),
  agentId: z.string(),

  modelId: z.string().nullable(),

  thinkingLevel: z.string().nullable(),

  lineage: z.string().nullable(),
  handoffFrom: z.string().nullable().optional(),
  archivedAt: z.number().nullable().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),

  ext: z.record(z.string(), z.unknown()),
});

const wireRowShape = sessionRowSchema;

export const sessionWireRowSchema: z.ZodType<SessionWireRow> = z.custom<SessionWireRow>(
  (value) => wireRowShape.safeParse(value).success,
);

export function sessionWireRowOf(claims: readonly RowCells[], row: SessionRow): SessionWireRow {
  return foldRowCells(claims, row) as unknown as SessionWireRow;
}

const viewShape = sessionRowSchema.extend({
  alive: z.boolean(),

  state: z.enum(["working", "pending", "idle"]).optional(),

  queued: z.number(),

  inputPaused: z.boolean().optional(),

  outputPaused: z.boolean().optional(),

  handingOff: z.boolean(),
});

export const sessionViewSchema: z.ZodType<SessionView> = z.custom<SessionView>(
  (value) => viewShape.safeParse(value).success,
);

export function sessionViewOf(
  claims: readonly RowCells[],
  row: SessionRow,
  session?: Session,
): SessionView {
  const wire = sessionWireRowOf(claims, row);

  if (session === undefined) {
    return { ...wire, alive: false, queued: 0, handingOff: false };
  }
  return {
    ...wire,
    alive: true,
    state: session.agent.state,

    queued: session.agent.inboxSize,
    inputPaused: session.agent.isInboxInputPaused,
    outputPaused: session.agent.isInboxOutputPaused,
    handingOff: session.isHandingOff(),
  };
}

export type SessionNameSource = z.infer<typeof sessionNameSourceSchema>;
export type SessionRow = z.infer<typeof sessionRowSchema>;

export interface SessionWireCells {}

export type SessionWireRow = SessionRow & SessionWireCells;
export type SessionView = SessionWireRow & z.infer<typeof viewShape>;
