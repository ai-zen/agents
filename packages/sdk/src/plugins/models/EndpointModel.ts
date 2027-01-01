import {
  AgentError,
  Model,
  type ChatParams,
  type ChatRequest,
  type ModelDeclaration,
  type ReasoningLevel,
} from "@ai-zen/agents-core";

import AsyncQueue from "@ai-zen/async-queue";
import {
  fetchEventSource,
  type EventSourceMessage,
  type FetchEventSourceInit,
} from "@ai-zen/node-fetch-event-source";
import { wireHeadersOf } from "./wireHeaders.js";
import { irRequestOf, type IRMessage, type IRRequest } from "./ir.js";
import { clipText, describe } from "../../app/document.js";
import { globalFetch, type Fetch } from "../../app/ports.js";
import { passThrough, type Translator } from "../../app/translator/index.js";

export interface ModelAssetSource {
  fileIdOf(asset_id: string, endpoint_id: string): Promise<string | undefined>;

  get(
    asset_id: string,
  ): Promise<{ readonly name?: string | null; readonly mime: string } | undefined>;

  bytesOf(asset_id: string): Promise<Uint8Array | undefined>;
}

export interface EndpointModelOptions {
  readonly id: string;

  readonly wireName: string;
  readonly declaration: ModelDeclaration;

  readonly base_url: string;
  readonly api_key: string;

  readonly endpoint_id?: string;

  readonly headers?: Readonly<Record<string, string>>;

  readonly provider_session_header?: string;

  readonly provider_session_id?: string;

  readonly assets?: ModelAssetSource;

  readonly fetch?: Fetch;

  readonly t?: Translator;
}

export type SystemMessagePlacement = "in-place" | "hoisted-to-top";

export abstract class EndpointModel extends Model<FetchEventSourceInit> {
  readonly id: string;
  readonly declaration: ModelDeclaration;

  protected readonly wireName: string;
  readonly endpoint_id: string | undefined;

  protected abstract readonly facePath: string;

  abstract readonly systemMessages: SystemMessagePlacement;
  private readonly base_url: string;

  protected readonly api_key: string;
  private readonly headers: Readonly<Record<string, string>>;
  private readonly provider_session_header: string | undefined;
  private readonly provider_session_id: string | undefined;
  protected readonly assets: ModelAssetSource | undefined;

  private readonly fetch: Fetch;

  protected readonly t: Translator;

  constructor(options: EndpointModelOptions) {
    super();
    this.id = options.id;
    this.wireName = options.wireName;
    this.declaration = options.declaration;
    this.base_url = options.base_url;
    this.api_key = options.api_key;
    this.endpoint_id = options.endpoint_id;
    this.headers = options.headers ?? {};
    this.provider_session_header = options.provider_session_header;
    this.provider_session_id = options.provider_session_id;
    this.assets = options.assets;
    this.fetch = options.fetch ?? globalFetch;
    this.t = options.t ?? passThrough;
  }

  protected abstract formatWire(request: IRRequest, stream?: boolean): Promise<unknown>;

  protected abstract formatReasoningLevel(level: ReasoningLevel): Record<string, unknown>;

  protected commonParams(
    params: ChatParams | undefined,
    names: {
      readonly max: string;
      readonly stop: string;
      readonly maxFallback?: number;
    },
  ): Record<string, unknown> {
    const wire: Record<string, unknown> = {};
    const max = params?.max_output_tokens ?? names.maxFallback;
    if (max !== undefined) wire[names.max] = max;
    if (params === undefined) return wire;
    if (params.reasoning_level !== undefined) {
      Object.assign(wire, this.formatReasoningLevel(params.reasoning_level));
    }
    if (params.temperature !== undefined) wire.temperature = params.temperature;
    if (params.stop !== undefined) wire[names.stop] = params.stop;
    return wire;
  }

  protected formatBody(request: ChatRequest): Promise<unknown> {
    return this.irOf(request).then((ir) => this.formatWire(ir));
  }

  private async irOf(request: ChatRequest): Promise<IRRequest> {
    return irRequestOf(request, {
      assets: this.assets,
      declaration: this.declaration,
      endpoint_id: this.endpoint_id,
      t: this.t,
    });
  }

  protected wireHeaders(): Record<string, string> {
    return wireHeadersOf({
      api_key: this.api_key,
      headers: this.headers,
      ...(this.provider_session_header === undefined
        ? {}
        : { provider_session_header: this.provider_session_header }),
      ...(this.provider_session_id === undefined
        ? {}
        : { provider_session_id: this.provider_session_id }),
    });
  }

  protected async post(
    body: unknown,
    init?: FetchEventSourceInit,
  ): Promise<AsyncIterable<EventSourceMessage>> {
    return eventsFrom(
      `${this.base_url}${this.facePath}`,
      {
        ...init,

        fetch: this.fetch,
        method: "POST",
        headers: this.wireHeaders(),
        body: JSON.stringify(body),
      },
      this.t,
    );
  }

  async complete(request: ChatRequest, signal?: AbortSignal): Promise<string> {
    let response: Response;
    try {
      response = await this.fetch(`${this.base_url}${this.facePath}`, {
        method: "POST",
        headers: this.wireHeaders(),
        body: JSON.stringify(await this.formatWire(await this.irOf(request), false)),
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (cause) {
      throw this.formatError(cause, "request-failed");
    }

    const text = await response.text();
    let payload: unknown;
    try {
      payload = JSON.parse(text) as unknown;
    } catch (cause) {
      if (!response.ok) {
        throw new AgentError("request-failed", statusSentence(response.status, text, this.t));
      }
      throw new AgentError(
        "request-failed",
        this.t("Cannot read the endpoint response: {why}", { why: describe(cause) }),
        { cause },
      );
    }

    if (!response.ok) {
      throw new AgentError("request-failed", statusSentence(response.status, text, this.t));
    }
    return this.textOfComplete(payload);
  }

  protected abstract textOfComplete(payload: unknown): string;

  protected formatError(error: unknown, code: "request-failed"): AgentError {
    if (error instanceof AgentError) return error;
    const wire = error as { status?: number; message?: string; error?: { message?: string } };
    const message = wire?.error?.message ?? wire?.message ?? String(error);
    const status = typeof wire?.status === "number" ? `HTTP ${wire.status}: ` : "";

    return new AgentError(
      code,
      this.t("Sending the request failed: {status}{message}", { status, message }),
      {
        cause: error,
      },
    );
  }
}

export function hoistsSystemMessages(model: Model): boolean {
  return model instanceof EndpointModel && model.systemMessages === "hoisted-to-top";
}

function statusSentence(status: number, text: string, t: Translator): string {
  const detail = clipText(text);
  return t("Cannot read the endpoint response: HTTP {status}{detail}", {
    status,
    detail: detail === "" ? "" : ` ${detail}`,
  });
}

export async function* streamPayloads(stream: AsyncIterable<unknown>): AsyncIterable<string> {
  for await (const raw of stream) {
    const data = (raw as { readonly data?: unknown }).data;
    if (typeof data !== "string") continue;
    if (data === "[DONE]") return;
    yield data;
  }
}

export function parseJsonChunk<T>(payload: string, t: Translator): T {
  try {
    return JSON.parse(payload) as T;
  } catch (cause) {
    throw new AgentError(
      "stream-failed",
      t("Cannot parse a chunk of the stream: {why}", { why: describe(cause) }),
      {
        cause,
      },
    );
  }
}

function eventsFrom(
  url: string,
  init: FetchEventSourceInit,
  t: Translator = passThrough,
): AsyncIterable<EventSourceMessage> {
  const callerOnopen = init.onopen;

  const queue = new AsyncQueue<EventSourceMessage>();
  let received = 0;
  let failure: unknown;

  const settle = (cause?: unknown): void => {
    if (cause !== undefined && failure === undefined) failure = cause;
    queue.done();
  };

  const signal = init.signal;
  const aborted = (): void => settle(new Error("Aborted"));
  if (signal?.aborted === true) aborted();
  else signal?.addEventListener("abort", aborted, { once: true });

  void fetchEventSource(url, {
    ...init,
    onopen: async (response) => {
      if (!response.ok) {
        const detail = clipText(await response.text());
        throw new AgentError(
          "request-failed",
          t("Cannot read the endpoint response: HTTP {status}{detail}", {
            status: response.status,
            detail: detail === "" ? "" : ` ${detail}`,
          }),
        );
      }

      await callerOnopen?.(response);
    },
    onmessage: (message) => {
      received += 1;
      queue.push(message);
    },
    onclose: () => settle(),
    onerror: (cause) => {
      init.onerror?.(cause);
      throw cause;
    },
  }).then(
    () => settle(),
    (cause: unknown) => settle(cause),
  );

  return (async function* () {
    for await (const message of queue) yield message;

    if (failure === undefined) {
      if (init.signal?.aborted === true) {
        throw new AgentError(
          "request-failed",
          t('Cannot read the stream of "{url}": the request was aborted', { url }),
        );
      }
      return;
    }
    if (failure instanceof AgentError) throw failure;

    if (received === 0) {
      throw new AgentError(
        "request-failed",
        t('Cannot connect to "{url}": {why}', { url, why: describe(failure) }),
      );
    }
    throw new AgentError(
      "stream-failed",
      t("Cannot read this stream: {why}", { why: describe(failure) }),
      {
        cause: failure,
      },
    );
  })();
}

export function plainTextOf(message: IRMessage): string | undefined {
  const content = message.content;
  if (typeof content === "string") return content === "" ? undefined : content;
  if (content === undefined) return undefined;

  let text = "";
  for (const section of content) {
    if (section.type !== "text") continue;
    text += text === "" ? section.text : `\n${section.text}`;
  }
  return text === "" ? undefined : text;
}

export function slotOf(slots: Map<number, number>, key: number | undefined): number {
  const at = key ?? 0;
  const known = slots.get(at);
  if (known !== undefined) return known;
  const slot = slots.size;
  slots.set(at, slot);
  return slot;
}
