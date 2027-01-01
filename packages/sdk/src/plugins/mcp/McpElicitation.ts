import type { App } from "../../app/App.js";
import { contentValuesOf, type FormField, type FormSchema } from "../form/types.js";
import type { Translator } from "../../app/translator/index.js";

export type ElicitAnswer =
  | { readonly action: "accept"; readonly content: Record<string, ElicitContentValue> }
  | { readonly action: "decline" }
  | { readonly action: "cancel" };

export type ElicitContentValue = string | number | boolean | string[];

export type McpElicitationPort = (
  session_id: string | undefined,
  params: unknown,
) => Promise<ElicitAnswer>;

export type McpElicitationDeps = Pick<App, "forms" | "sessions" | "log" | "translator">;

export class McpElicitation {
  private readonly inFlight = new WeakMap<object, (string | undefined)[]>();

  constructor(private readonly app: McpElicitationDeps) {}

  async withSession<T>(
    client: object | undefined,
    session_id: string | undefined,
    run: () => Promise<T>,
  ): Promise<T> {
    if (client === undefined) return await run();

    const stack = this.inFlight.get(client) ?? [];
    this.inFlight.set(client, stack);
    stack.push(session_id);
    try {
      return await run();
    } finally {
      stack.pop();
    }
  }

  currentSession(client: object): string | undefined {
    return this.inFlight.get(client)?.at(-1);
  }

  async answer(
    session_id: string | undefined,
    params: unknown,
    server: string,
  ): Promise<ElicitAnswer> {
    if (session_id === undefined) {
      return this.cancel(
        this.t('"{server}" asked for a form while no session was behind that call', { server }),
      );
    }
    if (this.app.sessions.get(session_id) === undefined) {
      return this.cancel(
        this.t('"{server}" asked for a form on a session that is not live any more', { server }),
      );
    }
    if (!isRecord(params)) {
      return this.cancel(this.t('"{server}" sent a form request with no parameters', { server }));
    }

    if (params.mode === "url") {
      return this.cancel(
        this.t('"{server}" asked for a url form, which this host does not declare', { server }),
      );
    }

    const message = typeof params.message === "string" ? params.message : "";
    const requestedSchema = formSchemaOf(params.requestedSchema);
    if (message === "" || requestedSchema === undefined) {
      return this.cancel(this.t('"{server}" asked for a form this host cannot render', { server }));
    }

    const asked = this.app.forms.askAwaitable({
      session_id,
      message,
      requestedSchema,

      blocking: true,
    });

    if (!asked.created) {
      return this.cancel(
        this.t('"{server}" asked for a form while another one is already hanging on that session', {
          server,
        }),
      );
    }

    const answer = await asked.answer;
    if (answer === undefined) {
      return this.cancel(
        this.t('the form "{server}" asked for was gone before anyone answered it', { server }),
      );
    }
    if (answer.action !== "accept") {
      return { action: answer.action };
    }

    const content = elicitContentOf(answer.content ?? {});
    if (content === undefined) {
      return this.cancel(
        this.t('the answer for "{server}" holds a value that cannot go on the MCP wire', {
          server,
        }),
      );
    }
    return { action: "accept", content };
  }

  private get t(): Translator {
    return this.app.translator.t;
  }

  private cancel(why: string): ElicitAnswer {
    this.app.log.warn(this.t('[mcp] {why}; the server is told "cancel"', { why }));
    return { action: "cancel" };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function formSchemaOf(requested: unknown): FormSchema | undefined {
  if (!isRecord(requested) || requested.type !== "object") return undefined;
  if (!isRecord(requested.properties)) return undefined;

  const properties: Record<string, FormField> = {};
  for (const [name, raw] of Object.entries(requested.properties)) {
    const field = fieldOf(raw);
    if (field === undefined) return undefined;
    properties[name] = field;
  }

  const required = requiredOf(requested.required);
  if (required === undefined) return undefined;
  if (required.some((name) => !(name in properties))) return undefined;

  return {
    type: "object",
    properties,
    ...(required.length === 0 ? {} : { required }),
  };
}

function requiredOf(raw: unknown): string[] | undefined {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return undefined;
  return raw.every((name) => typeof name === "string") ? (raw as string[]) : undefined;
}

function fieldOf(raw: unknown): FormField | undefined {
  if (!isRecord(raw)) return undefined;

  const title = typeof raw.title === "string" ? { title: raw.title } : {};
  const description = typeof raw.description === "string" ? { description: raw.description } : {};

  if (raw.type === "string") {
    const choice = choiceOf(raw);
    const format = FORMATS.find((one) => one === raw.format);
    const minLength = numberOf(raw.minLength);
    const maxLength = numberOf(raw.maxLength);
    return {
      type: "string",
      ...title,
      ...description,
      ...(typeof raw.default === "string" ? { default: raw.default } : {}),

      ...(format === undefined ? {} : { format }),
      ...(minLength === undefined ? {} : { minLength }),
      ...(maxLength === undefined ? {} : { maxLength }),
      ...(choice === undefined
        ? {}
        : {
            enum: choice.values,
            ...(choice.names === undefined ? {} : { enumNames: choice.names }),
          }),
    };
  }

  if (raw.type === "number" || raw.type === "integer") {
    const minimum = numberOf(raw.minimum);
    const maximum = numberOf(raw.maximum);
    return {
      type: raw.type,
      ...title,
      ...description,
      ...(typeof raw.default === "number" ? { default: raw.default } : {}),
      ...(minimum === undefined ? {} : { minimum }),
      ...(maximum === undefined ? {} : { maximum }),
    };
  }

  if (raw.type === "boolean") {
    return {
      type: "boolean",
      ...title,
      ...description,
      ...(typeof raw.default === "boolean" ? { default: raw.default } : {}),
    };
  }

  if (raw.type === "array") {
    const items = choiceOf(raw.items);
    if (items === undefined) return undefined;
    const minItems = numberOf(raw.minItems);
    const maxItems = numberOf(raw.maxItems);
    return {
      type: "array",
      ...title,
      ...description,
      items: {
        type: "string",
        enum: items.values,
        ...(items.names === undefined ? {} : { enumNames: items.names }),
      },
      ...(Array.isArray(raw.default) && raw.default.every((one) => typeof one === "string")
        ? { default: raw.default as string[] }
        : {}),
      ...(minItems === undefined ? {} : { minItems }),
      ...(maxItems === undefined ? {} : { maxItems }),
    };
  }

  return undefined;
}

const FORMATS = ["email", "uri", "date", "date-time"] as const;

function choiceOf(raw: unknown): { values: string[]; names?: string[] } | undefined {
  if (!isRecord(raw)) return undefined;

  if (Array.isArray(raw.enum) && raw.enum.every((one) => typeof one === "string")) {
    const values = raw.enum as string[];
    const names =
      Array.isArray(raw.enumNames) &&
      raw.enumNames.length === values.length &&
      raw.enumNames.every((one) => typeof one === "string")
        ? (raw.enumNames as string[])
        : undefined;
    return names === undefined ? { values } : { values, names };
  }

  const titled = Array.isArray(raw.oneOf)
    ? raw.oneOf
    : Array.isArray(raw.anyOf)
      ? raw.anyOf
      : undefined;
  if (titled === undefined || titled.length === 0) return undefined;
  if (!titled.every((one) => isRecord(one) && typeof one.const === "string")) return undefined;

  const values = titled.map((one) => (one as { const: string }).const);
  const names = titled.every((one) => isRecord(one) && typeof one.title === "string")
    ? titled.map((one) => (one as { title: string }).title)
    : undefined;
  return names === undefined ? { values } : { values, names };
}

function numberOf(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}

function elicitContentOf(
  content: Record<string, unknown>,
): Record<string, ElicitContentValue> | undefined {
  return contentValuesOf(content);
}
