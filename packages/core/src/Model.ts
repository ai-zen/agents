import type { AgentNS } from "./AgentNS.js";

/** 一名模型的事实：能收哪些模态、会不会发工具调用 */
export interface ModelDeclaration {
  readonly input: readonly ("text" | "image" | "file")[];
  readonly tools: boolean;
}

/** 一次请求：整段历史交给模型，外加这一段执行体手上那几把工具 */
export interface ChatRequest {
  readonly messages: readonly AgentNS.Message[];
  /** 这一轮要用哪几把工具；没有工具时是空数组，方言那边因此不带 `tools` 那一格 */
  readonly tools: readonly AgentNS.ToolDefine[];
}

/**
 * 模型适配的契约。一趟请求由三个钩子串成：拼请求体、发出去、把回来的流译成增量。
 * 这里会出什么错：`post` 的返回值若被先整体读完再交给 `formatStream`，流式就退化成一次性返回 ——
 * 症状只是界面上「字一次性跳出来」，没有任何一处报错。
 */
export abstract class Model {
  abstract readonly id: string;
  abstract readonly declaration: ModelDeclaration;

  async *run(request: ChatRequest, signal?: AbortSignal): AsyncIterable<AgentNS.Delta> {
    const body = this.formatBody(request);
    const stream = await this.post(body, signal);
    yield* this.formatStream(stream);
  }

  /** 请求体这一族怎么摆 */
  protected abstract formatBody(request: ChatRequest): unknown;

  /**
   * 发出去，交回「原始的一片一片」——不是解好的事件，也不是先读完整的正文。
   * 非 2xx 在这一步变成 `AgentError`；流里读到一半出错是 `stream-failed`，两者由 `run` 的调用方分开看。
   * 这里会出什么错：把这一格的返回值定成一个响应对象，换一种传输（SSE 库、本地假端点）就要改契约；
   * 定成 `AsyncIterable` 之后，谁发的不重要，只要交得出片。
   */
  protected abstract post(body: unknown, signal?: AbortSignal): Promise<AsyncIterable<unknown>>;

  /** 回来的流译成增量；一片一条，收尾帧之后结束 */
  protected abstract formatStream(stream: AsyncIterable<unknown>): AsyncIterable<AgentNS.Delta>;
}
