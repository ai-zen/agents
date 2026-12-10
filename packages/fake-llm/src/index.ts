/**
 * 假模型端点：OpenAI 兼容的 `/chat/completions`，把一句话按 SSE 逐片发出去。
 *
 * 只用 `node:http`，不引本仓任何包：它替的是模型提供方，而那一边不认识调用方的内部形状。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** 末帧的用量三格 */
export interface FakeLlmUsage {
  readonly prompt_tokens: number;
  readonly completion_tokens: number;
  readonly total_tokens: number;
}

/** 回什么：正文与用量 */
export interface FakeLlmReply {
  readonly content?: string;
  readonly usage?: FakeLlmUsage;
}

export interface FakeLlmOptions {
  /** 缺省由系统分配 */
  readonly port?: number;
  readonly reply?: FakeLlmReply;
}

export interface FakeLlm {
  /** 端点根地址，写进宿主的模型配置 */
  readonly url: string;
  readonly port: number;
  /** 收到的请求，按到达顺序 */
  readonly requests: unknown[];
  close(): Promise<void>;
}

const DEFAULT_CONTENT = "假答复";
const DEFAULT_USAGE: FakeLlmUsage = { prompt_tokens: 21, completion_tokens: 7, total_tokens: 28 };
/** 正文切几片：大于 1 才证明调用方是把流拼起来的，而不是一次收全 */
const PIECES = 3;
const MODEL = "fake-model";

export async function startFakeLlm(options: FakeLlmOptions = {}): Promise<FakeLlm> {
  const requests: unknown[] = [];
  const server = createServer((request, response) => {
    void handle(request, response);
  });

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // 调用方在响应写完之前挂断时，再写会抛 ERR_STREAM_DESTROYED；那是它取消了这次请求，
    // 不是本端点的事故，不该让它冒成未捕获的异常
    response.on("error", () => {});

    const body = parseJson(await readBody(request));
    requests.push({ method: request.method, path: request.url, body });

    const wantsStream = (body as { stream?: unknown } | null)?.stream === true;
    if (!wantsStream || request.url?.endsWith("/chat/completions") !== true) {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          error: { message: "Cannot serve: only streamed chat completions are implemented" },
        }),
      );
      return;
    }

    const content = options.reply?.content ?? DEFAULT_CONTENT;
    const usage = options.reply?.usage ?? DEFAULT_USAGE;

    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });

    const send = (payload: Record<string, unknown>): void => {
      const chunk = {
        id: "chatcmpl-fake",
        object: "chat.completion.chunk",
        created: 0,
        model: MODEL,
        ...payload,
      };
      response.write(`data: ${JSON.stringify(chunk)}\n\n`);
    };

    // 帧序照 chat-completions：首片只报 role，中间逐片报正文，末片报结束原因与用量，再 [DONE]
    send({
      choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }],
    });
    for (const piece of splitPieces(content)) {
      send({ choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] });
    }
    send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage });
    response.write("data: [DONE]\n\n");
    response.end();
  }

  return {
    url: `http://127.0.0.1:${port}/v1`,
    port,
    requests,
    close: () => closeServer(server),
  };
}

/** 一段正文切成大小相近的几片；切分只动位置不动内容，拼回去必须一字不差 */
function splitPieces(text: string): string[] {
  if (text.length <= 1) return [text];
  const size = Math.ceil(text.length / PIECES);
  const pieces: string[] = [];
  for (let at = 0; at < text.length; at += size) pieces.push(text.slice(at, at + size));
  return pieces;
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => resolve(body));
  });
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    // 还挂着的长连接也要断：只关监听的话，收尾会一直等那些连接自己结束
    server.closeAllConnections();
    server.close(() => resolve());
  });
}
