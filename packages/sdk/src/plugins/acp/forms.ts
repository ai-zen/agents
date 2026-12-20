import type {
  ClientCapabilities,
  CreateElicitationRequest,
  CreateElicitationResponse,
  ElicitationContentValue,
  ElicitationPropertySchema,
  ElicitationSchema,
  MultiSelectItems,
} from "@agentclientprotocol/sdk/experimental/v2";

import type { FormAnswer, FormField, FormRequest, FormSchema } from "../../modules/form/types.js";
import { sessionUpdateFrameSchema } from "../../modules/session/updates.js";

type StringField = Extract<FormField, { type: "string" }>;
type NumericField = Extract<FormField, { type: "number" | "integer" }>;
type ArrayField = Extract<FormField, { type: "array" }>;

export function elicitationFormAdvertised(
  capabilities: ClientCapabilities | null | undefined,
): boolean {
  const form = capabilities?.elicitation?.form;
  return form !== undefined && form !== null;
}

export type FormRoute =
  | { readonly kind: "ask"; readonly params: CreateElicitationRequest }
  | { readonly kind: "cancel"; readonly reason: string };

export function formRouteOf(form: FormRequest, advertised: boolean): FormRoute {
  if (!advertised) {
    return {
      kind: "cancel",
      reason: "the client advertised no form elicitation capability on this connection",
    };
  }
  const requestedSchema = elicitationSchemaOf(form.requestedSchema);
  if (requestedSchema === undefined) {
    return {
      kind: "cancel",
      reason: "the form's schema has a shape that cannot be put on the ACP wire",
    };
  }
  return {
    kind: "ask",
    params: {
      mode: "form",
      sessionId: form.sessionId,
      message: form.message,
      requestedSchema,
    },
  };
}

export function elicitationSchemaOf(schema: FormSchema): ElicitationSchema | undefined {
  const properties: Record<string, ElicitationPropertySchema> = {};
  for (const [name, field] of Object.entries(schema.properties)) {
    const property = elicitationPropertyOf(field);
    if (property === undefined) return undefined;
    properties[name] = property;
  }
  const required = schema.required ?? [];
  if (required.some((name) => !(name in properties))) return undefined;
  return {
    type: "object",
    properties,
    ...(required.length === 0 ? {} : { required: [...required] }),
  };
}

function elicitationPropertyOf(field: FormField): ElicitationPropertySchema | undefined {
  switch (field.type) {
    case "string":
      return stringPropertyOf(field);
    case "number":
    case "integer":
      return numericPropertyOf(field);
    case "boolean":
      return {
        type: "boolean",
        ...labelled(field),
        ...(field.default === undefined ? {} : { default: field.default }),
      };
    case "array":
      return arrayPropertyOf(field);
  }
}

function stringPropertyOf(field: StringField): ElicitationPropertySchema | undefined {
  if (!isCount(field.minLength) || !isCount(field.maxLength)) return undefined;
  const base = {
    type: "string" as const,
    ...labelled(field),
    ...(field.format === undefined ? {} : { format: field.format }),
    ...(field.minLength === undefined ? {} : { minLength: field.minLength }),
    ...(field.maxLength === undefined ? {} : { maxLength: field.maxLength }),
    ...(field.default === undefined ? {} : { default: field.default }),
  };

  const values = field.enum;
  if (values === undefined) return base;

  if (values.length === 0) return undefined;
  const names = field.enumNames;
  if (names === undefined) return { ...base, enum: [...values] };
  if (names.length !== values.length) return undefined;
  return {
    ...base,
    oneOf: values.map((value, at) => ({ const: value, title: names[at] })),
  };
}

function numericPropertyOf(field: NumericField): ElicitationPropertySchema | undefined {
  const bounds = {
    ...labelled(field),
    ...(field.minimum === undefined ? {} : { minimum: field.minimum }),
    ...(field.maximum === undefined ? {} : { maximum: field.maximum }),
    ...(field.default === undefined ? {} : { default: field.default }),
  };
  if (field.type === "integer") {
    if (!isWhole(field.minimum) || !isWhole(field.maximum) || !isWhole(field.default)) {
      return undefined;
    }
    return { type: "integer", ...bounds };
  }
  if (
    !isFiniteNumber(field.minimum) ||
    !isFiniteNumber(field.maximum) ||
    !isFiniteNumber(field.default)
  ) {
    return undefined;
  }
  return { type: "number", ...bounds };
}

function arrayPropertyOf(field: ArrayField): ElicitationPropertySchema | undefined {
  if (!isCount(field.minItems) || !isCount(field.maxItems)) return undefined;
  const items = itemsOf(field.items);
  if (items === undefined) return undefined;
  return {
    type: "array",
    ...labelled(field),
    items,
    ...(field.default === undefined ? {} : { default: [...field.default] }),
    ...(field.minItems === undefined ? {} : { minItems: field.minItems }),
    ...(field.maxItems === undefined ? {} : { maxItems: field.maxItems }),
  };
}

function itemsOf(items: {
  enum: readonly string[];
  enumNames?: readonly string[];
}): MultiSelectItems | undefined {
  const values = items.enum;
  if (values.length === 0) return undefined;
  const names = items.enumNames;
  if (names === undefined) return { type: "string", enum: [...values] };
  if (names.length !== values.length) return undefined;
  return { anyOf: values.map((value, at) => ({ const: value, title: names[at] })) };
}

function labelled(field: { title?: string; description?: string }): {
  title?: string;
  description?: string;
} {
  return {
    ...(field.title === undefined ? {} : { title: field.title }),
    ...(field.description === undefined ? {} : { description: field.description }),
  };
}

function isCount(value: number | undefined): boolean {
  return value === undefined || (Number.isInteger(value) && value >= 0);
}

function isWhole(value: number | undefined): boolean {
  return value === undefined || Number.isInteger(value);
}

function isFiniteNumber(value: number | undefined): boolean {
  return value === undefined || Number.isFinite(value);
}

export function formAnswerOf(response: CreateElicitationResponse): FormAnswer | undefined {
  if (response.action === "accept") {
    const content = contentOf(response.content);
    return content === undefined ? undefined : { action: "accept", content };
  }
  return { action: response.action === "decline" ? "decline" : "cancel" };
}

function contentOf(raw: unknown): Record<string, ElicitationContentValue> | undefined {
  if (raw === null || raw === undefined) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const content: Record<string, ElicitationContentValue> = {};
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

export type FormFrame =
  | { readonly kind: "other" }
  | { readonly kind: "broken"; readonly why: string }
  | {
      readonly kind: "shown";
      readonly sessionId: string;
      readonly forms: readonly FormRequest[];
    };

export function formFrameOf(frame: unknown): FormFrame {
  if (typeof frame !== "object" || frame === null) return { kind: "other" };
  const update = (frame as Record<string, unknown>)["update"];
  if (typeof update !== "object" || update === null) return { kind: "other" };
  if ((update as Record<string, unknown>)["sessionUpdate"] !== "_form") return { kind: "other" };

  const parsed = sessionUpdateFrameSchema.safeParse(frame);
  if (!parsed.success) {
    return { kind: "broken", why: parsed.error.issues.map((one) => one.message).join("; ") };
  }
  const read = parsed.data.update;
  if (read.sessionUpdate !== "_form") {
    return { kind: "broken", why: "the frame parsed as something other than a form update" };
  }
  return { kind: "shown", sessionId: parsed.data.sessionId, forms: read.forms };
}

export class FormAsks {
  private readonly asked = new Map<string, Map<string, AbortController>>();

  claim(sessionId: string, formId: string): AbortController | undefined {
    const forms = this.asked.get(sessionId) ?? new Map<string, AbortController>();
    if (forms.has(formId)) return undefined;
    const controller = new AbortController();
    forms.set(formId, controller);
    this.asked.set(sessionId, forms);
    return controller;
  }

  retain(sessionId: string, hanging: readonly string[]): void {
    const forms = this.asked.get(sessionId);
    if (forms === undefined) return;
    for (const [formId, controller] of forms) {
      if (hanging.includes(formId)) continue;
      controller.abort();
      forms.delete(formId);
    }
    if (forms.size === 0) this.asked.delete(sessionId);
  }

  forget(sessionId: string): void {
    this.retain(sessionId, []);
  }

  clear(): void {
    for (const sessionId of [...this.asked.keys()]) this.forget(sessionId);
  }
}
