/**
 * 内核认得的那一类失败：`code` 给分支用，句子给人读。
 * 这里会出什么错：`code` 在类型上只是一串字符串，写错一个不会有编译错；按码分支的那一侧认不出
 * 它，于是「端点拒绝」与「宿主自己的 bug」落到同一个兜底处理上。
 */
export class AgentError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AgentError";
    this.code = code;
  }
}
