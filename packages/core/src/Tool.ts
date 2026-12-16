import { AgentNS } from "./AgentNS.js";
import type { ToolCallContext } from "./ToolCallContext.js";

/**
 * 工具的端口：模型看得见的三格声明 + 一次调用。
 *
 * 声明那三格就是请求体里 `tools[].function` 的内容（名字、描述、参数 JSON Schema），模型按它们
 * 决定要不要调、怎么填参数；`call` 是这一次调用的实现。
 *
 * 三格都是只读的：工具实例在装配期造好、之后被多个会话共用，声明跟着实例走，改它就是改模型眼里
 * 的工具表 —— 那件事没有第二个入口。
 * 这里会出什么错：把声明拆到两处（实例上一份、请求体里另拼一份），某一把工具的 schema 改了之后
 * 模型看到的还是旧的那一份，而工具按新的那一种解析参数，两边对不上时只会报成「参数不对」。
 */
export interface Tool {
  /** 模型在 `tool_calls[].function.name` 里点名的那个名字 */
  readonly name: string;
  /** 给模型读的一句话：这把工具是干什么的 */
  readonly description: string;
  /** 参数的 JSON Schema；模型照着它填 `arguments` */
  readonly parameters: AgentNS.ToolParameters;

  /**
   * 这两格是给**装配那三道筛**看的，内核一个都不读：
   * - `requires`：要根上有哪一格（域的名字），没有就不让这把工具出现在模型面前；
   * - `requiresModelInput`：要模型收得了哪一种输入（看图要模型能收图），不收就不出现。
   *
   * 内核只把它们当声明原样放着，判定在装配那一侧 —— 在这里筛会把「这台宿主没有素材域」变成
   * 一条模型看得见的未知工具。
   */
  readonly requires?: string;
  readonly requiresModelInput?: "image" | "file";

  /**
   * 跑这一次调用。参数已经由内核按 `arguments` 解析好（解析失败时 `parsedArgs` 为空、`parseError`
   * 有值，那时这里根本不会被调用）。
   * 交回一句文本，或者一组内容块；抛出的异常会被内核折成一条 tool 消息，不中断循环。
   */
  call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult>;
}

/**
 * 工具的**声明**三格：请求体里 `tools[].function` 的那一份（`Tool` 身上模型看得见的那一半）。
 *
 * 与 {@link Tool} 分开的理由是「那一半能存、也能从库里装回来」：`call` 是活引用，落库就没了；
 * 而模型看到的是什么、要不要重发一份新的，只取决于这三格 —— 冻结的那一份（`AgentContext.sentTools`）
 * 因此只要这三格，也只能拿它来看，不能拿它来跑（派发仍旧按名字现查 `agent.tools`）。
 * 这里会出什么错：把 `sentTools` 写成 `Tool[]`，签会话的冻结份于是要带一个叫不起来的 `call` ——
 * 一份从库里装回来的工具定义只能编出一个假实现，而那把假工具被谁调到就是一条假的工具结果。
 */
export type ToolDeclaration = Pick<Tool, "name" | "description" | "parameters">;
