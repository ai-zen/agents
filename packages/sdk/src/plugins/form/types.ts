import { z } from "zod";

const stringFieldSchema = z.object({
  type: z.literal("string"),
  title: z.string().optional(),
  description: z.string().optional(),
  default: z.string().optional(),

  format: z.enum(["email", "uri", "date", "date-time"]).optional(),
  minLength: z.number().optional(),
  maxLength: z.number().optional(),

  enum: z.array(z.string()).readonly().optional(),

  enumNames: z.array(z.string()).readonly().optional(),
});

const numericFieldSchema = z.object({
  type: z.enum(["number", "integer"]),
  title: z.string().optional(),
  description: z.string().optional(),
  default: z.number().optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
});

const booleanFieldSchema = z.object({
  type: z.literal("boolean"),
  title: z.string().optional(),
  description: z.string().optional(),
  default: z.boolean().optional(),
});

const arrayFieldSchema = z.object({
  type: z.literal("array"),
  title: z.string().optional(),
  description: z.string().optional(),
  items: z.object({
    type: z.literal("string"),
    enum: z.array(z.string()).readonly(),
    enumNames: z.array(z.string()).readonly().optional(),
  }),
  default: z.array(z.string()).readonly().optional(),
  minItems: z.number().optional(),
  maxItems: z.number().optional(),
});

export const formFieldSchema = z.union([
  stringFieldSchema,
  numericFieldSchema,
  booleanFieldSchema,
  arrayFieldSchema,
]);

export const formSchemaSchema = z.object({
  type: z.literal("object"),
  properties: z.record(z.string(), formFieldSchema),
  required: z.array(z.string()).readonly().optional(),
});

export const formActionSchema = z.enum(["accept", "decline", "cancel"]);

export const formAnswerSchema = z.object({
  action: formActionSchema,
  content: z.record(z.string(), z.unknown()).optional(),
});

export const formRequestSchema = z.object({
  id: z.string(),
  session_id: z.string(),

  message: z.string(),
  requestedSchema: formSchemaSchema,

  blocking: z.boolean(),

  buttons: z.array(formActionSchema).readonly().optional(),
  created_at: z.number(),
});

export type FormField = z.infer<typeof formFieldSchema>;
export type FormSchema = z.infer<typeof formSchemaSchema>;
export type FormAction = z.infer<typeof formActionSchema>;
export type FormAnswer = z.infer<typeof formAnswerSchema>;
export type FormRequest = z.infer<typeof formRequestSchema>;

export interface AskInput {
  readonly session_id: string;
  readonly message: string;
  readonly requestedSchema: FormSchema;
  readonly blocking?: boolean;
  readonly buttons?: readonly FormAction[];
}

export type ContentValue = string | number | boolean | string[];

export function contentValuesOf(raw: unknown): Record<string, ContentValue> | undefined {
  if (raw === null || raw === undefined) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const content: Record<string, ContentValue> = {};
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      content[name] = value;
      continue;
    }
    if (Array.isArray(value) && value.every((one) => typeof one === "string")) {
      content[name] = [...(value as string[])];
      continue;
    }
    return undefined;
  }
  return content;
}
