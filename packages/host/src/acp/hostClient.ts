/**
 * 对那台常驻宿主的 ws 客户端：只走 `session.*` 那几条过程与订阅那一条。
 *
 * 线上的形状是 tRPC 的 ws 那一条：发出去 `{ id, jsonrpc, method, params: { path, input } }`，
 * 回来 `{ id, result: { type } }`；订阅先来一片 `started`，之后每片 `data`，退订发
 * `{ id, method: "subscription.stop" }`。
 * 这里会出什么错：把一条订阅的那几片与普通答复混在一张表里，订阅的第一片就会被当成「这一次调用
 * 的答复」，此后那一段会话上的每一次更新都落进没有人读的地方。
 */
import WebSocket from "ws";

/** 宿主那一侧答回来的失败：分类、业务码、成品句子、可选细节，与 `HostError` 那四格一一对上 */
export class HostFailure extends Error {
  constructor(
    readonly category: string | undefined,
    readonly hostCode: string | undefined,
    message: string,
    readonly details: unknown,
  ) {
    super(message);
    this.name = "HostFailure";
  }
}

/** 一条挂着不动的流：`stop` 之后这一段会话上的更新不再往这边来 */
export interface HostStream {
  stop(): void;
}

export interface HostConnection {
  query(path: string, input: unknown): Promise<unknown>;
  mutate(path: string, input: unknown): Promise<unknown>;
  /** 订阅一条流；订阅自己断了的时候叫 `onLost` */
  subscribe(
    path: string,
    input: unknown,
    onFrame: (frame: unknown) => void,
    onLost: (cause: unknown) => void,
  ): HostStream;
  close(): Promise<void>;
}

/** 等答复的那一条：交回值或交回失败 */
interface WaitingCall {
  deliver(value: unknown): void;
  fail(cause: unknown): void;
}

/** 挂着的那一条流：每一片交给谁，断了叫谁 */
interface StreamHandlers {
  onFrame(frame: unknown): void;
  onLost(cause: unknown): void;
}

export async function connectHost(url: string): Promise<HostConnection> {
  const socket = new WebSocket(url);
  await opened(socket);

  const waiting = new Map<number, WaitingCall>();
  const streams = new Map<number, StreamHandlers>();
  let nextId = 1;

  const send = (message: Record<string, unknown>): void => {
    socket.send(JSON.stringify(message));
  };

  /** 连接断了：等着的与挂着的都不会再有人来答，逐条按「连不上」收场 */
  const failAll = (cause: unknown): void => {
    const calls = [...waiting.values()];
    const open = [...streams.values()];
    waiting.clear();
    streams.clear();
    for (const call of calls) call.fail(cause);
    for (const stream of open) stream.onLost(cause);
  };

  const accept = (raw: unknown): void => {
    let message: unknown;
    try {
      message = JSON.parse(String(raw));
    } catch (cause) {
      failAll(new Error("Cannot read a frame from the host: it is not JSON", { cause }));
      return;
    }
    if (typeof message !== "object" || message === null) return;
    const record = message as Record<string, unknown>;
    const id = record["id"];
    // 这一侧发出去的 id 都是数字；别的 id 不属于本进程的任何一次调用
    if (typeof id !== "number") return;

    const error = record["error"];
    if (error !== undefined) {
      const failure = failureOf(error);
      const stream = streams.get(id);
      if (stream !== undefined) {
        streams.delete(id);
        stream.onLost(failure);
        return;
      }
      waiting.get(id)?.fail(failure);
      waiting.delete(id);
      return;
    }

    const result = record["result"];
    if (typeof result !== "object" || result === null) return;
    const envelope = result as Record<string, unknown>;
    const type = envelope["type"];
    if (type === "started") {
      waiting.get(id)?.deliver(undefined);
      waiting.delete(id);
      return;
    }
    if (type === "stopped") {
      streams.delete(id);
      return;
    }
    const stream = streams.get(id);
    if (stream !== undefined) {
      stream.onFrame(envelope["data"]);
      return;
    }
    waiting.get(id)?.deliver(envelope["data"]);
    waiting.delete(id);
  };

  socket.on("message", accept);
  socket.on("close", () => failAll(new Error("The connection to the host closed")));
  socket.on("error", (cause) => failAll(cause));

  const call = (method: "query" | "mutation", path: string, input: unknown): Promise<unknown> => {
    const id = nextId;
    nextId += 1;
    return new Promise((deliver, fail) => {
      waiting.set(id, { deliver, fail });
      send({ id, jsonrpc: "2.0", method, params: { path, input } });
    });
  };

  return {
    query: (path, input) => call("query", path, input),
    mutate: (path, input) => call("mutation", path, input),

    /**
     * 订阅一条流。`started` 那一片也走 `waiting`：对端在挂上之前就拒掉（比如会话不在）时，
     * 失败要落到 `onLost` 上，而不是消失在一个没有人读的地方。
     */
    subscribe(path, input, onFrame, onLost): HostStream {
      const id = nextId;
      nextId += 1;
      streams.set(id, { onFrame, onLost });
      waiting.set(id, {
        deliver: () => {},
        fail: (cause) => {
          streams.delete(id);
          onLost(cause);
        },
      });
      send({ id, jsonrpc: "2.0", method: "subscription", params: { path, input } });

      return {
        stop(): void {
          if (!streams.delete(id)) return;
          waiting.delete(id);
          // 退订没有答复：本地这一条当场摘掉，对端此后不再往这边发
          if (socket.readyState === WebSocket.OPEN) {
            send({ id, jsonrpc: "2.0", method: "subscription.stop" });
          }
        },
      };
    },

    async close(): Promise<void> {
      for (const id of [...streams.keys()]) {
        streams.delete(id);
        waiting.delete(id);
        if (socket.readyState === WebSocket.OPEN) {
          send({ id, jsonrpc: "2.0", method: "subscription.stop" });
        }
      }
      failAll(new Error("The connection to the host is closing"));
      await closed(socket);
    },
  };
}

function opened(socket: WebSocket): Promise<void> {
  if (socket.readyState === WebSocket.OPEN) return Promise.resolve();
  return new Promise((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", (cause) => {
      reject(new Error(`Cannot reach the host at ${socket.url}`, { cause }));
    });
  });
}

function closed(socket: WebSocket): Promise<void> {
  if (socket.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise((resolve) => {
    socket.once("close", () => resolve());
    socket.close();
  });
}

/**
 * 宿主那一帧里的失败：句子是我们的成品句，业务码与分类在 `data` 下
 * （`hostCode` / `hostCategory` / `hostDetails`）。
 * 这里会出什么错：拿 `error.code` 去分支 —— 那是 tRPC 自己的数字码，同一件事在这一边就成了
 * 另一个码，会话不在了与宿主炸了分不开。
 */
function failureOf(error: unknown): HostFailure {
  const record =
    typeof error === "object" && error !== null ? (error as Record<string, unknown>) : {};
  const data =
    typeof record["data"] === "object" && record["data"] !== null
      ? (record["data"] as Record<string, unknown>)
      : {};
  return new HostFailure(
    typeof data["hostCategory"] === "string" ? data["hostCategory"] : undefined,
    typeof data["hostCode"] === "string" ? data["hostCode"] : undefined,
    typeof record["message"] === "string" ? record["message"] : String(record["message"]),
    data["hostDetails"],
  );
}
