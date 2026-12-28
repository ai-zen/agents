import { AgentNS } from "@ai-zen/agents-core";
import { z } from "zod";

import { foldRowCells, type RowCells } from "../../app/Rows.js";
import type { Session } from "./Session.js";

export const sessionNameSourceSchema = z.enum(["default", "auto", "user", "handoff"]);

export const sessionRowSchema = z.object({
  id: z.string(),
  workspace_id: z.string(),
  name: z.string(),
  name_source: sessionNameSourceSchema,
  pinned: z.boolean(),
  agent_id: z.string(),

  model_id: z.string().nullable(),

  reasoning_level: z.string().nullable(),

  lineage: z.string().nullable(),
  handoff_from: z.string().nullable().optional(),
  archived_at: z.number().nullable().optional(),
  created_at: z.number(),
  updated_at: z.number(),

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

  state: z.enum(AgentNS.AGENT_STATES).optional(),

  queued: z.number(),

  input_paused: z.boolean().optional(),

  output_paused: z.boolean().optional(),

  handing_off: z.boolean(),

  attended: z.boolean(),
});

export const sessionViewSchema: z.ZodType<SessionView> = z.custom<SessionView>(
  (value) => viewShape.safeParse(value).success,
);

export function sessionViewOf(
  claims: readonly RowCells[],
  row: SessionRow,
  session: Session | undefined,
  attended: boolean,
): SessionView {
  const wire = sessionWireRowOf(claims, row);

  if (session === undefined) {
    return { ...wire, alive: false, queued: 0, handing_off: false, attended };
  }
  return {
    ...wire,
    alive: true,
    state: session.agent.state,

    queued: session.agent.inboxSize,
    input_paused: session.agent.isInboxInputPaused,
    output_paused: session.agent.isInboxOutputPaused,
    handing_off: session.isHandingOff(),
    attended,
  };
}

export type SessionNameSource = z.infer<typeof sessionNameSourceSchema>;
export type SessionRow = z.infer<typeof sessionRowSchema>;

export interface SessionWireCells {}

export type SessionWireRow = SessionRow & SessionWireCells;
export type SessionView = SessionWireRow & z.infer<typeof viewShape>;
