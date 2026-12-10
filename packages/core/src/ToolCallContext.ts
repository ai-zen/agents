/**
 * 一次工具调用拿到的现场：在哪个目录里跑、属于哪段会话、以及这一轮的中止信号。
 *
 * 目录从调用现场取，不从构造参数取：工具是无状态单例，一个类一份实例，不按目录实例化。
 * 这里会出什么错：有人拿 `sessionId` 去读另一段会话的历史 —— 那一格今天只是「我是谁」，
 * 没有谁能拿它绕开权限；真长出一条能投回自己那段会话的路之后，授权要在那条路上单独判。
 */
export interface ToolCallContext {
  /** 工具该在哪个目录里工作；绝对路径 */
  readonly cwd: string;
  /** 这一轮的中止信号：用户点停止时它会被 abort，跑得久的工具要自己轮询它 */
  readonly signal: AbortSignal;
  /** 这条工具属于哪段会话；不经会话造出来的执行体没有这一格 */
  readonly sessionId?: string;
}

/**
 * 执行体从哪里知道自己是哪一段：目录与会话身份。
 * 用函数要而不用值，是因为换模型、换目录时不想重建执行体；调用点在每次工具调用那一刻。
 */
export interface AgentContext {
  readonly cwd: string;
  readonly sessionId: string;
}
