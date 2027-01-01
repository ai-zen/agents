import type { App } from "../../app/App.js";
import type { Translator } from "../../app/translator/index.js";
import { HostError } from "../../app/errors.js";
import { pushSessionUpdate } from "../session/push.js";
import type { AskInput, FormAnswer, FormField, FormRequest } from "./types.js";

export type FormDeps = Pick<App, "events" | "sessions" | "translator" | "clock" | "ids" | "log">;

export interface AskedForm {
  readonly request: FormRequest;
  readonly created: boolean;

  readonly answer: Promise<FormAnswer | undefined>;
}

export class Forms {
  private readonly requests = new Map<string, FormRequest>();

  private readonly waiting = new Map<string, (answer: FormAnswer | undefined) => void>();

  constructor(private readonly deps: FormDeps) {}

  askAwaitable(input: AskInput): AskedForm {
    const { request, created } = this.create(input);
    const answer = created
      ? new Promise<FormAnswer | undefined>((resolve) => {
          this.waiting.set(request.id, resolve);
        })
      : Promise.resolve(undefined);
    this.publish(request);
    return { request, created, answer };
  }

  get(id: string): FormRequest | undefined {
    return this.requests.get(id);
  }

  list(session_id: string): FormRequest[] {
    return [...this.requests.values()].filter((request) => request.session_id === session_id);
  }

  pending(): FormRequest[] {
    return [...this.requests.values()];
  }

  async answer(id: string, answer: FormAnswer): Promise<FormRequest> {
    const request = this.get(id);
    if (request === undefined) {
      throw this.missing(id);
    }

    const normalized = normalize(
      request,
      answer,
      this.deps.translator.at({
        workspace_id: (await this.deps.sessions.row(request.session_id))?.workspace_id,
      }),
    );

    this.take(request);
    this.deps.events.emit({
      name: "form.answered",
      session_id: request.session_id,
      form_id: id,
      answer: normalized,
    });
    this.publishStream(request.session_id);
    const settle = this.waiting.get(id);
    this.waiting.delete(id);

    settle?.(normalized);
    return request;
  }

  forget(session_id: string): void {
    const request = this.list(session_id)[0];
    if (request === undefined) return;
    this.take(request);
    const settle = this.waiting.get(request.id);
    this.waiting.delete(request.id);
    settle?.(undefined);
  }

  private create(input: AskInput): { request: FormRequest; created: boolean } {
    const existing = this.list(input.session_id)[0];
    if (existing !== undefined) return { request: existing, created: false };

    return {
      created: true,
      request: {
        id: this.deps.ids.next(),
        session_id: input.session_id,
        message: input.message,
        requestedSchema: input.requestedSchema,
        ...(input.buttons === undefined ? {} : { buttons: [...new Set(input.buttons)] }),

        blocking: input.blocking ?? true,
        created_at: this.deps.clock.now(),
      },
    };
  }

  private publish(request: FormRequest): void {
    if (this.requests.get(request.id) === request) return;

    this.requests.set(request.id, request);
    this.deps.events.emit({
      name: "form.requested",
      session_id: request.session_id,
      request,
    });
    this.publishStream(request.session_id);
  }

  private take(request: FormRequest): void {
    this.requests.delete(request.id);
  }

  private publishStream(session_id: string): void {
    pushSessionUpdate(this.deps.sessions, this.deps.log, {
      session_id,
      update: () => ({ sessionUpdate: "_form", forms: this.list(session_id) }),
      what: "its form state could not be delivered",
      fail: (id, why) =>
        this.deps.translator.t('Could not push form state to session "{session_id}": {why}', {
          session_id: id,
          why,
        }),
    });
  }

  private missing(id: string): HostError {
    return new HostError(
      "form-missing",
      this.deps.translator.t(
        'No form with id "{form_id}" is awaiting an answer (it may have been answered already)',
        {
          form_id: id,
        },
      ),
      { entity: "form", form_id: id },
    );
  }
}

function normalize(request: FormRequest, answer: FormAnswer, t: Translator): FormAnswer {
  if (answer.action !== "accept") {
    return { action: answer.action };
  }

  const content = answer.content ?? {};
  const { properties, required } = request.requestedSchema;

  for (const name of required ?? []) {
    if (!(name in content)) throw invalid(t, request.id, t("missing field {name}", { name }));
  }

  for (const [name, value] of Object.entries(content)) {
    const field = properties[name];
    if (field === undefined)
      throw invalid(t, request.id, t("the form has no field named {name}", { name }));
    const problem = checkField(field, value, t);
    if (problem !== undefined)
      throw invalid(t, request.id, t("{name}: {problem}", { name, problem }));
  }

  return { action: "accept", content };
}

function checkField(field: FormField, value: unknown, t: Translator): string | undefined {
  switch (field.type) {
    case "string":
      if (typeof value !== "string") return t("must be a string");
      if (field.enum !== undefined && !field.enum.includes(value))
        return t("not one of the allowed values");
      if (field.minLength !== undefined && value.length < field.minLength) return t("too short");
      if (field.maxLength !== undefined && value.length > field.maxLength) return t("too long");
      return undefined;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) return t("must be a number");
      return rangeProblem(field, value, t);
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value)) return t("must be an integer");
      return rangeProblem(field, value, t);
    case "boolean":
      return typeof value === "boolean" ? undefined : t("must be a boolean");
    case "array": {
      if (!Array.isArray(value)) return t("must be an array");
      if (!value.every((item) => typeof item === "string" && field.items.enum.includes(item))) {
        return t("contains an item that is not one of the allowed values");
      }
      if (field.minItems !== undefined && value.length < field.minItems) return t("too few items");
      if (field.maxItems !== undefined && value.length > field.maxItems) return t("too many items");
      return undefined;
    }
  }
}

function rangeProblem(
  field: { minimum?: number; maximum?: number },
  value: number,
  t: Translator,
): string | undefined {
  if (field.minimum !== undefined && value < field.minimum) return t("below the minimum");
  if (field.maximum !== undefined && value > field.maximum) return t("above the maximum");
  return undefined;
}

function invalid(t: Translator, form_id: string, reason: string): HostError {
  return new HostError(
    "form-answer-invalid",
    t('The answer to form "{form_id}" does not satisfy the form: {reason}', { form_id, reason }),
    { entity: "form", form_id, reason },
  );
}
