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

/** 一次工具调用：名字与一段 JSON 参数，`id` 是这条结果要回指的那把钥匙 */
export interface FakeLlmToolCall {
  readonly id: string;
  readonly name: string;
  /** 参数按 JSON 字符串给：流里的 `arguments` 就是一段一段的字符串 */
  readonly arguments: string;
}

/**
 * 回什么：正文与用量，或者一组工具调用。
 * `toolCalls` 非空时这一轮回的就是工具调用，`content` 不再发：模型的「我要调工具」与「我说完了」
 * 是两种回话，混在一条里会让调用方分不清这一轮到底该接工具还是该收尾。
 */
export interface FakeLlmReply {
  readonly content?: string;
  readonly usage?: FakeLlmUsage;
  readonly toolCalls?: readonly FakeLlmToolCall[];
}

export interface FakeLlmOptions {
  /** 缺省由系统分配 */
  readonly port?: number;
  /**
   * 按到达顺序一条一条取：第 n 次请求用第 n 条，取空了就回到 `reply`。
   * 造「同一段对话里几轮各有各的回法」靠它：起名那一次请求要回的是标题，不是正文。
   * 这里会出什么错：把队列当成「按会话」分，一条会话的第二轮拿到的仍是第一条，起名那一轮于是收到
   * 一段正文，清洗之后名字看着像是模型乱答。
   */
  readonly replies?: readonly FakeLlmReply[];
  readonly reply?: FakeLlmReply;
}

export interface FakeLlm {
  /** 端点根地址，写进宿主的模型配置 */
  readonly url: string;
  readonly port: number;
  /** 收到的请求，按到达顺序 */
  readonly requests: unknown[];
  /**
   * 卡住开关：开着的时候到达的请求先收下、不应答，关掉之后它们按到达顺序接着答。
   * 造两种现场靠它：一是「上一句还在跑、下一句还压在调用方的队列里没人取」，
   * 二是「订阅方挂上来了再放流，不用去赌那几片会不会先发完」。
   * 这里会出什么错：把卡住的请求算成没收到，调用方等一个永远不会出现的请求数；
   * 或者放开的时候不把卡着的那几次交回去，那几轮就一直停在调用方眼里。
   */
  hold(value: boolean): void;
  close(): Promise<void>;
}

const DEFAULT_CONTENT = "假答复";
const DEFAULT_USAGE: FakeLlmUsage = { prompt_tokens: 21, completion_tokens: 7, total_tokens: 28 };
/** 正文切几片：大于 1 才证明调用方是把流拼起来的，而不是一次收全 */
const PIECES = 3;
const MODEL = "fake-model";

export async function startFakeLlm(options: FakeLlmOptions = {}): Promise<FakeLlm> {
  const requests: unknown[] = [];
  /** 还没发出去的回复，按请求到达顺序取 */
  const queued = [...(options.replies ?? [])];
  /** 现在收到的请求要不要先卡住；卡着的请求等它放开才写第一行 */
  let holding = false;
  const held: (() => void)[] = [];
  const release = (): void => {
    holding = false;
    // 卡着的那几次一起放：谁先到谁先答
    while (held.length > 0) held.shift()?.();
  };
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
    // 回复在到达这一刻就定下来：卡着的几条放开时是同时写的，谁先答不该决定谁拿哪一条
    const queuedReply = queued.shift();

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

    const reply = queuedReply ?? options.reply;
    const content = reply?.content ?? DEFAULT_CONTENT;
    const usage = reply?.usage ?? DEFAULT_USAGE;
    const toolCalls = reply?.toolCalls ?? [];

    // 卡住放在写头之前：开着的时候调用方那边连响应头都还没拿到，看起来就是「请求发出去了没动静」
    if (holding) await new Promise<void>((resolve) => held.push(resolve));
    // 卡着的时候调用方可能已经挂断（那一轮随宿主一起没了）：对着一条断掉的连接再写会抛
    if (response.destroyed) return;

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

    if (toolCalls.length > 0) {
      // 每把工具的调用分三片发：名字与空参数、参数的前半、参数的后半。
      // 拼装规则要能把这几片拼回原来那一串，一片发完就证明不了这件事
      for (const [index, call] of toolCalls.entries()) {
        send({
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index,
                    id: call.id,
                    type: "function",
                    function: { name: call.name, arguments: "" },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        });
        const half = Math.ceil(call.arguments.length / 2);
        for (const piece of [call.arguments.slice(0, half), call.arguments.slice(half)]) {
          if (piece === "") continue;
          send({
            choices: [
              {
                index: 0,
                delta: { tool_calls: [{ index, function: { arguments: piece } }] },
                finish_reason: null,
              },
            ],
          });
        }
      }
      send({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage });
      response.write("data: [DONE]\n\n");
      response.end();
      return;
    }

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
    hold: (value) => {
      if (value) holding = true;
      else release();
    },
    // 收尾时也放一次：卡着的请求不放开，那些连接不会自己走到头
    close: () => {
      release();
      return closeServer(server);
    },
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
