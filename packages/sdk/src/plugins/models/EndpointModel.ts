import {
  AgentError,
  AgentNS,
  Model,
  type ChatRequest,
  type ModelDeclaration,
} from "@ai-zen/agents-core";

import AsyncQueue from "@ai-zen/async-queue";
import {
  fetchEventSource,
  type EventSourceMessage,
  type FetchEventSourceInit,
} from "@ai-zen/node-fetch-event-source";
import { wireHeadersOf } from "./wireHeaders.js";
import { describe } from "../../app/document.js";
import { globalFetch, type Fetch } from "../../app/ports.js";
import { passThrough, type Translator } from "../../app/translator/index.js";

export interface ModelAssetSource {
  fileIdOf(assetId: string, endpointId: string): string | undefined;

  contentOf(
    assetId: string,
  ): Promise<{ readonly bytes: Uint8Array; readonly mimeType: string } | undefined>;
}

export interface EndpointModelOptions {
  readonly id: string;

  readonly wireName: string;
  readonly declaration: ModelDeclaration;

  readonly baseUrl: string;
  readonly apiKey: string;

  readonly endpointId?: string;

  readonly headers?: Readonly<Record<string, string>>;

  readonly providerSessionHeader?: string;

  readonly providerSessionId?: string;

  readonly assets?: ModelAssetSource;

  readonly fetch?: Fetch;

  readonly t?: Translator;
}

export type SystemMessagePlacement = "in-place" | "hoisted-to-top";

export type WireAsset =
  { readonly fileId: string } | { readonly url: string; readonly mimeType: string };

export abstract class EndpointModel extends Model<FetchEventSourceInit> {
  readonly id: string;
  readonly declaration: ModelDeclaration;

  protected readonly wireName: string;
  readonly endpointId: string | undefined;

  protected abstract readonly facePath: string;

  abstract readonly systemMessages: SystemMessagePlacement;
  private readonly baseUrl: string;

  protected readonly apiKey: string;
  private readonly headers: Readonly<Record<string, string>>;
  private readonly providerSessionHeader: string | undefined;
  private readonly providerSessionId: string | undefined;
  protected readonly assets: ModelAssetSource | undefined;

  private readonly fetch: Fetch;

  protected readonly t: Translator;

  constructor(options: EndpointModelOptions) {
    super();
    this.id = options.id;
    this.wireName = options.wireName;
    this.declaration = options.declaration;
    this.baseUrl = options.baseUrl;
    this.apiKey = options.apiKey;
    this.endpointId = options.endpointId;
    this.headers = options.headers ?? {};
    this.providerSessionHeader = options.providerSessionHeader;
    this.providerSessionId = options.providerSessionId;
    this.assets = options.assets;
    this.fetch = options.fetch ?? globalFetch;
    this.t = options.t ?? passThrough;
  }

  protected abstract formatBody(request: ChatRequest, stream?: boolean): Promise<unknown>;

  protected wireHeaders(): Record<string, string> {
    return wireHeadersOf({
      apiKey: this.apiKey,
      headers: this.headers,
      ...(this.providerSessionHeader === undefined
        ? {}
        : { providerSessionHeader: this.providerSessionHeader }),
      ...(this.providerSessionId === undefined
        ? {}
        : { providerSessionId: this.providerSessionId }),
    });
  }

  protected async wireAsset(block: AgentNS.AssetImageSection): Promise<WireAsset> {
    if (this.endpointId !== undefined) {
      const fileId = this.assets?.fileIdOf(block.assetId, this.endpointId);
      if (fileId !== undefined) return { fileId };
    }
    const content = await this.assets?.contentOf(block.assetId);
    if (content === undefined) {
      throw new AgentError(
        "asset-unsupported",
        this.t("无法发送图片「{assetId}」：该图片的字节未加载", { assetId: block.assetId }),
      );
    }
    const mime = block.mimeType ?? content.mimeType;
    return {
      url: `data:${mime};base64,${Buffer.from(content.bytes).toString("base64")}`,
      mimeType: mime,
    };
  }

  protected async post(
    body: unknown,
    init?: FetchEventSourceInit,
  ): Promise<AsyncIterable<EventSourceMessage>> {
    return eventsFrom(
      `${this.baseUrl}${this.facePath}`,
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
      response = await this.fetch(`${this.baseUrl}${this.facePath}`, {
        method: "POST",
        headers: this.wireHeaders(),
        body: JSON.stringify(await this.formatBody(request, false)),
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
        this.t("无法读取端点响应：{why}", { why: describe(cause) }),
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

    return new AgentError(code, this.t("请求发送失败：{status}{message}", { status, message }), {
      cause: error,
    });
  }
}

export function hoistsSystemMessages(model: Model): boolean {
  return model instanceof EndpointModel && model.systemMessages === "hoisted-to-top";
}

function statusSentence(status: number, text: string, t: Translator): string {
  const detail = text.replace(/\s+/g, " ").trim().slice(0, 300);
  return t("无法读取端点响应：HTTP {status}{detail}", {
    status,
    detail: detail === "" ? "" : ` ${detail}`,
  });
}

export function eventsFrom(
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
        const detail = (await response.text()).replace(/\s+/g, " ").trim().slice(0, 300);
        throw new AgentError(
          "request-failed",
          t("无法读取端点响应：HTTP {status}{detail}", {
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
        throw new AgentError("request-failed", t("无法读取「{url}」的流：请求已中止", { url }));
      }
      return;
    }
    if (failure instanceof AgentError) throw failure;

    if (received === 0) {
      throw new AgentError(
        "request-failed",
        t("无法连接「{url}」：{why}", { url, why: describe(failure) }),
      );
    }
    throw new AgentError("stream-failed", t("无法读取该流：{why}", { why: describe(failure) }), {
      cause: failure,
    });
  })();
}
