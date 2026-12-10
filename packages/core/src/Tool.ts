import type { ToolCallContext } from "./ToolCallContext.js";

/**
 * 一个工具：名字、一句说明、一份参数 schema，以及怎么跑。
 *
 * 无状态单例：一个类一份实例，不按目录实例化；目录从 `ToolCallContext` 取，其余依赖从根取。
 * 这里会出什么错：`call` 抛出去的异常被当成一轮的失败 —— 模型只会看到一条「宿主出错了」，
 * 而它本来可以换个参数再试一次；内核因此把异常折成一条工具结果，循环接着转。
 */
export interface Tool {
  readonly name: string;
  /** 一句给模型看的话：什么时候该用它 */
  readonly description: string;
  /** 参数的 JSON Schema；形状由工具自己拥有，内核与方言都只把它原样转手 */
  readonly parameters: unknown;
  /**
   * 根上必须有这一格，这个工具才能工作（例如素材域）。没声明就是不依赖。
   * 这一笔只声明，筛不筛是装配那一处的事。
   */
  readonly requires?: string;
  /** 模型必须能收这类输入；收不了的话这个工具不该出现在它面前。没声明就是不限 */
  readonly requiresModelInput?: "image" | "file";
  /**
   * 跑一次，交回给模型看的那一段文字。参数是解析好的 JSON 值，形状由 `parameters` 说了算。
   * 这里会出什么错：工具自己去改历史或去发请求，它能看见的那一份与会话那一份从此各说各的。
   */
  call(input: unknown, ctx: ToolCallContext): Promise<string>;
}
