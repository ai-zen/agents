import type { App } from "../../app/App.js";
import { describe } from "../../app/document.js";
import type { Translator } from "../../app/translator/index.js";
import { HostError } from "../../app/errors.js";
import type { AskInput, FormAnswer, FormField, FormRequest } from "./types.js";

export type FormDeps = Pick<App, "events" | "sessions" | "translator" | "clock" | "ids" | "log">;

export interface AskedForm {
  readonly request: FormRequest;
  readonly created: boolean;

  readonly answer: Promise<FormAnswer | undefined>;
}

export class Forms {
  private readonly requests = new Map<string, FormRequest>();

  private readonly hanging = new Map<string, string>();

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
    const id = this.hanging.get(session_id);
    if (id === undefined) return [];
    const request = this.requests.get(id);
    return request === undefined ? [] : [request];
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
    this.hanging.set(request.session_id, request.id);
    this.deps.events.emit({
      name: "form.requested",
      session_id: request.session_id,
      request,
    });
    this.publishStream(request.session_id);
  }

  private take(request: FormRequest): void {
    this.requests.delete(request.id);
    if (this.hanging.get(request.session_id) === request.id) {
      this.hanging.delete(request.session_id);
    }
  }

  private publishStream(session_id: string): void {
    const live = this.deps.sessions.get(session_id);
    if (live === undefined) return;
    void (async () => {
      const session = await this.deps.sessions.liveIfAssembled(
        session_id,
        live,
        "它的表单状态无法送达",
      );
      if (session === undefined) return;
      try {
        session.emitUpdate({ sessionUpdate: "_form", forms: this.list(session_id) });
      } catch (cause) {
        this.deps.log.warn(
          this.deps.translator.t("无法向会话「{session_id}」推送表单状态：{why}", {
            session_id,
            why: describe(cause),
          }),
        );
      }
    })();
  }

  private missing(id: string): HostError {
    return new HostError(
      "form-missing",
      this.deps.translator.t("没有 id 为 {form_id} 的表单在等待答复（可能已经答复过）", {
        form_id: id,
      }),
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
    if (!(name in content)) throw invalid(t, request.id, t("缺少字段 {name}", { name }));
  }

  for (const [name, value] of Object.entries(content)) {
    const field = properties[name];
    if (field === undefined) throw invalid(t, request.id, t("表单中没有字段 {name}", { name }));
    const problem = checkField(field, value, t);
    if (problem !== undefined) throw invalid(t, request.id, `${name}：${problem}`);
  }

  return { action: "accept", content };
}

function checkField(field: FormField, value: unknown, t: Translator): string | undefined {
  switch (field.type) {
    case "string":
      if (typeof value !== "string") return t("应为字符串");
      if (field.enum !== undefined && !field.enum.includes(value)) return t("不在候选值中");
      if (field.minLength !== undefined && value.length < field.minLength) return t("长度不足");
      if (field.maxLength !== undefined && value.length > field.maxLength) return t("超过长度上限");
      return undefined;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) return t("应为数字");
      return rangeProblem(field, value, t);
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value)) return t("应为整数");
      return rangeProblem(field, value, t);
    case "boolean":
      return typeof value === "boolean" ? undefined : t("应为布尔值");
    case "array": {
      if (!Array.isArray(value)) return t("应为数组");
      if (!value.every((item) => typeof item === "string" && field.items.enum.includes(item))) {
        return t("包含不在候选值中的项");
      }
      if (field.minItems !== undefined && value.length < field.minItems) return t("项数少于下限");
      if (field.maxItems !== undefined && value.length > field.maxItems) return t("项数超过上限");
      return undefined;
    }
  }
}

function rangeProblem(
  field: { minimum?: number; maximum?: number },
  value: number,
  t: Translator,
): string | undefined {
  if (field.minimum !== undefined && value < field.minimum) return t("小于最小值");
  if (field.maximum !== undefined && value > field.maximum) return t("大于最大值");
  return undefined;
}

function invalid(t: Translator, form_id: string, reason: string): HostError {
  return new HostError(
    "form-answer-invalid",
    t("表单「{form_id}」的答复不符合要求：{reason}", { form_id, reason }),
    { entity: "form", form_id, reason },
  );
}
