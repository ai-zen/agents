import type { App } from "../../app/App.js";
import type { FormField, FormSchema } from "../../modules/form/types.js";
import type { Translator } from "../../modules/translator/index.js";

export type ElicitAnswer =
  | { readonly action: "accept"; readonly content: Record<string, ElicitContentValue> }
  | { readonly action: "decline" }
  | { readonly action: "cancel" };

export type ElicitContentValue = string | number | boolean | string[];

export type McpElicitationPort = (
  sessionId: string | undefined,
  params: unknown,
) => Promise<ElicitAnswer>;

const inFlight = new WeakMap<object, (string | undefined)[]>();

export async function withElicitationSession<T>(
  client: object | undefined,
  sessionId: string | undefined,
  run: () => Promise<T>,
): Promise<T> {
  if (client === undefined) return await run();

  const stack = inFlight.get(client) ?? [];
  inFlight.set(client, stack);
  stack.push(sessionId);
  try {
    return await run();
  } finally {
    stack.pop();
  }
}

export function currentElicitationSession(client: object): string | undefined {
  return inFlight.get(client)?.at(-1);
}

export type McpElicitationDeps = Pick<App, "forms" | "sessions" | "log" | "translator">;

export class McpElicitation {
  constructor(private readonly app: McpElicitationDeps) {}

  async answer(
    sessionId: string | undefined,
    params: unknown,
    server: string,
  ): Promise<ElicitAnswer> {
    if (sessionId === undefined) {
      return this.cancel(this.t("「{server}」在一个没有会话的调用上索要表单", { server }));
    }
    if (this.app.sessions.get(sessionId) === undefined) {
      return this.cancel(this.t("「{server}」在一个已不在运行的会话上索要表单", { server }));
    }
    if (!isRecord(params)) {
      return this.cancel(this.t("「{server}」发来的表单请求没有参数", { server }));
    }

    if (params.mode === "url") {
      return this.cancel(
        this.t("「{server}」索要 url 形式的表单，而本宿主并未声明支持这种形式", { server }),
      );
    }

    const message = typeof params.message === "string" ? params.message : "";
    const requestedSchema = formSchemaOf(params.requestedSchema);
    if (message === "" || requestedSchema === undefined) {
      return this.cancel(this.t("「{server}」索要的表单本宿主无法呈现", { server }));
    }

    const asked = this.app.forms.askAwaitable({
      sessionId,
      message,
      requestedSchema,

      blocking: true,
    });

    if (!asked.created) {
      return this.cancel(
        this.t("「{server}」索要表单时，该会话上已经有一个表单在等着答复", { server }),
      );
    }

    const answer = await asked.answer;
    if (answer === undefined) {
      return this.cancel(this.t("「{server}」索要的表单在有人答复之前就不在了", { server }));
    }
    if (answer.action !== "accept") {
      return { action: answer.action };
    }

    const content = elicitContentOf(answer.content ?? {});
    if (content === undefined) {
      return this.cancel(
        this.t("「{server}」的表单答复里有一个无法送上 MCP 协议的取值", { server }),
      );
    }
    return { action: "accept", content };
  }

  private get t(): Translator {
    return this.app.translator.t;
  }

  private cancel(why: string): ElicitAnswer {
    this.app.log.warn(this.t("[mcp] {why}；已告知该服务器「cancel」", { why }));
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
  const folded: Record<string, ElicitContentValue> = {};
  for (const [name, value] of Object.entries(content)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      folded[name] = value;
      continue;
    }
    if (Array.isArray(value) && value.every((one) => typeof one === "string")) {
      folded[name] = [...(value as string[])];
      continue;
    }
    return undefined;
  }
  return folded;
}
