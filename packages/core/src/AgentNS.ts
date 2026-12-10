/** 内核对外的那一套语言：一条消息、一片增量、用量、对外报的状态与寿命。 */
export namespace AgentNS {
  export type Role = "system" | "user" | "assistant" | "tool";

  /**
   * 一段会话里的一条内容。
   * 这里会出什么错：`finish_reason` 与 `usage` 说的是那一轮请求，不是这段文字 —— 谁把它们当成
   * 正文的一部分去拼或去比对，拼出来的历史就会随端点改口而变。
   */
  export interface Message {
    id: string;
    createdAt: number;
    role: Role;
    content: string;
    /** 这一轮请求为什么停下；流还没走到末帧时这一格不出现 */
    finish_reason?: string;
    /** 这一轮请求花了多少 token；端点只在末帧给 */
    usage?: Usage;
  }

  /** 流里的一片：这一段正文、这一片带来的角色与结束原因，以及末帧的用量 */
  export interface Delta {
    content?: string;
    role?: Role;
    finish_reason?: string;
    usage?: Usage;
  }

  export interface Usage {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  }

  /** 对外报的那一格：`pending` 是「还有输入没被取走」，`working` 是正在跑这一轮 */
  export type AgentState = "working" | "pending" | "idle";

  /** 常驻（再来一次还用同一个执行体）还是只用一次（跑完就关门） */
  export type AgentLifetime = "resident" | "one-shot";
}
