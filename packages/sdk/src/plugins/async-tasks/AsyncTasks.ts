/**
 * 后台任务这一个模块挂在根上的服务（`app.tasks`，`TRD.md` §9）：一件「起完就走、结果将来回来」的事。
 *
 * 四个动作：起（命令 / 定时）、拿任务 id、把结果按「急」那一档投回发起它的那段会话、收掉在途的那些。
 * 投递**只有一处实现**（{@link AsyncTasks.deliver}）：两把工具都走它，与 `mcp/McpTaskNotice.ts` 那条
 * 通知同一个口径（`Sessions.get` 取活物 → `liveIfAssembled` 接住装配失败 → `Session.push`）——
 * 不另造一条投递路，落库与推给客户端仍由会话自己那一份观察去做。
 *
 * ## 为什么结果取「急」那一档
 *
 * 等这条结果的一方十有八九正卡在轮询上（`exec` 里一条 `sleep`、`async_timeout`、反复 `get_mcp_task_result`）。内循环只在
 * 「工具跑完、下一次请求还没发」那个边界取一次件，且只认 `high`（`core/Agent.ts` 的 `landHigh`）——
 * 取低的话那一批永远不会结束：模型一直在调工具，结果一直递不进去，一个 3 秒的后台命令被一串 `sleep`
 * 堵到永不返回（`ACCEPTANCE.md` 2.16 / 6.26、PRD 4.1「投递分急缓两档」）。
 *
 * ## 收在途的那两条路
 *
 * 一是**这一段会话没了**（`agent.on("kill" / "stop")`）：结果已经没有收件人，命令立刻杀进程组、定时器
 * 清掉。停机走的就是这一条 —— `App.stop()` 的 `Sessions.closeAll()` 把每一段活着的会话都 kill 掉。
 * 二是显式 {@link AsyncTasks.cancel}（按任务 id 收一个）；它今天唯一的调用方是上面那一条，于是
 * 「收」这个动作只有一份实现。
 *
 * 收掉一条**命令**与收掉一个**定时器**在结果上不一样，这是事实不是疏漏：命令被杀之后仍旧有一份
 * 「它跑出来的那些字节 + 被谁停的」，那份结果照旧走投递（会话已经没了，于是落成一行日志）；定时器
 * 被清掉就没有「到点」这件事，什么都不投。
 *
 * 这里会出什么错：把投递写成 `Sessions.post()` —— 那一条的来源固定是 `{ kind: "agent" }`，而这条结果
 * 是宿主代一个定时器/子进程说话（`{ kind: "system", label }`，旧版同形），界面上会显示成「另一段会话
 * 说的」；或者投不回去时重试/抛错 —— 一段已经关掉的会话会被一条后台结果叫起来，而叫它起来的那一句
 * 不在任何人的决定里。
 */
import type { Agent } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { commandOutputContent } from "../builtin-tools/commandOutput.js";
import { type CommandResult, runCommand } from "../builtin-tools/commandRun.js";
import { describe } from "../../app/document.js";
import { ASYNC_EXEC_TOOL, ASYNC_TIMEOUT_TOOL } from "./names.js";

/** 这个模块从根上取的那几格：投递要会话域，输出上限与中断策略要配置（每次现读，不在构造时抄一份） */
export type AsyncTasksDeps = Pick<App, "settings" | "sessions" | "log">;

/**
 * `setTimeout` 能吃下的最大延时（2^31-1 毫秒）。再长它**立刻**触发（溢出成负数），于是一次跨月的定时
 * 在下一拍就报「时间到了」—— 见 {@link AsyncTasks.timer} 的分段排法。
 */
const MAX_TIMER_MS = 2_147_483_647;

/** 一个还没结束的任务，以及怎么立刻收掉它 */
interface InFlight {
  /** 归哪一段会话：那一段没了就要把它名下的全部收掉 */
  readonly sessionId: string;
  /** 收掉：命令杀整个进程组、定时器清掉。已经收过的再收一次是空动作 */
  cancel(): void;
}

export class AsyncTasks {
  /** 还没结束的任务，按任务 id */
  private readonly inflight = new Map<string, InFlight>();
  /** 已经挂上「这一段的执行体没了就收」那一拍的会话：挂在事件上，一个会话只挂一次 */
  private readonly supervised = new Set<string>();
  /**
   * 开着几个任务了：任务 id 的序号。
   *
   * 一台宿主一个计数器（不是一段会话一个）：id 只在这一段会话的对话里被对上一次，前缀已经说明了
   * 是哪一个工具，而按会话各存一份计数就得跟着会话生灭一起清 —— 多一张要维护的表。
   */
  private count = 0;

  constructor(private readonly app: AsyncTasksDeps) {}

  /**
   * 起一条命令就跑，立刻交回任务 id；命令结束时把输出与退出状态按「急」那一档投回这一段会话。
   *
   * 不 await 命令：工具调用当场返回，「结果什么时候回来」不是这一次调用能定下的事（旧版同一口径）。
   * `cwd` 由调用方给（工具从 `ToolCallContext` 取，不从构造参数取，`TRD.md` §8）。
   *
   * `timeoutMs` 到点由 `runCommand` 杀整个进程组 —— 与 `exec` 同一份实现，这里不另写一套收法。
   */
  exec(input: {
    readonly sessionId: string;
    readonly agent: Agent;
    readonly command: string;
    readonly cwd: string;
    readonly timeoutMs?: number;
  }): string {
    const { sessionId, agent, command, cwd, timeoutMs } = input;
    const taskId = this.nextId(ASYNC_EXEC_TOOL);
    // 收掉这一条命令 = 中止它：`runCommand` 收到 abort 会杀整个进程组，并交回一份
    // `terminated: "aborted"` 的结果 —— 那一份照样走投递（见文件头最后一段）
    const controller = new AbortController();
    this.track(taskId, { sessionId, cancel: () => controller.abort() });
    this.supervise(sessionId, agent);

    const run = runCommand({
      command,
      cwd,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      signal: controller.signal,
    });
    void run.result
      .then(async (result) => {
        const body = await commandOutputContent({
          tool: ASYNC_EXEC_TOOL,
          result,
          // 上限现读，而且按**启这一条时所在那个目录**那一层合成（`TRD.md` §18：项目 → 数据根 → 默认）：
          // 用户改完配置，此后回来的结果按新的那一份折（不在构造时抄一份）
          limit: this.app.settings.scoped({ cwd }).maxToolOutput,
        });
        await this.deliver({
          sessionId,
          label: ASYNC_EXEC_TOOL,
          content: withEnvelope(body, {
            task: ASYNC_EXEC_TOOL,
            taskId,
            command,
            ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
            message: outcomeMessage(result, command, timeoutMs),
          }),
        });
      })
      .catch((cause: unknown) => {
        // 结果已经在手上、却没能变成一条消息（落盘失败、正文序列化失败）：这一条要说出来，
        // 否则模型等的是一个永远不会来的结果
        this.app.log.warn(`[async-tasks] task "${taskId}" ended but its result was not delivered: ${describe(cause)}`);
      })
      .finally(() => {
        this.inflight.delete(taskId);
      });

    return taskId;
  }

  /**
   * 排一次定时，立刻交回任务 id；过 `ms` 毫秒把一条消息按「急」那一档投回这一段会话。
   *
   * 超过 {@link MAX_TIMER_MS} 的等待要**分段排**：`setTimeout` 拿到更长的延时会立刻触发。分段之后
   * 每一段到点再排下一段，对外仍然是一次定时（模型手上还是那一个任务 id，只投一条）。
   */
  timer(input: { readonly sessionId: string; readonly agent: Agent; readonly ms: number }): string {
    const { sessionId, agent, ms } = input;
    const taskId = this.nextId(ASYNC_TIMEOUT_TOOL);
    let remaining = ms;
    let timer: NodeJS.Timeout;

    const tick = (): void => {
      remaining -= MAX_TIMER_MS;
      if (remaining > 0) {
        timer = setTimeout(tick, Math.min(remaining, MAX_TIMER_MS));
        return;
      }
      // 到点：任务结束。摘在投递之前 —— 投递是一条不等待的异步动作，摘在这里才有「已经结束」这回事
      this.inflight.delete(taskId);
      void this.deliver({
        sessionId,
        label: ASYNC_TIMEOUT_TOOL,
        content: JSON.stringify({
          task: ASYNC_TIMEOUT_TOOL,
          taskId,
          ms,
          message: `Time is up: timer "${taskId}" was set for ${ms}ms and has fired.`,
        }),
      });
    };

    timer = setTimeout(tick, Math.min(ms, MAX_TIMER_MS));
    this.track(taskId, { sessionId, cancel: () => clearTimeout(timer) });
    this.supervise(sessionId, agent);
    return taskId;
  }

  /**
   * 收掉一个还没结束的任务：交回 `true` 表示它本来在。认不出 id（已经结束了、或者根本是别人手上的）
   * 交回 `false` —— 收两遍不是错，只是没有第二件事发生。
   *
   * 今天唯一的调用方是「这一段会话没了」那一拍（{@link supervise}）：后台任务没有「取消」这把工具
   * （模型手上只有「起」与「等」，见 PRD 3.1），所以收在途只有一个来路。
   */
  cancel(taskId: string): boolean {
    const task = this.inflight.get(taskId);
    if (task === undefined) return false;
    this.inflight.delete(taskId);
    task.cancel();
    return true;
  }

  /**
   * 把一条结果投回这一段会话 —— 后台任务唯一的出口。
   *
   * 投递不创建、不复活会话：那一段没有活物、装配没成、或者队列已经关了，这条结果就此丢掉并记一行
   * 日志。不抛给谁、不重试、也不留下来等 —— 这段会话已经不在了，等到谁回来都是在替用户做主。
   * 一句话覆盖三种「投不回去」，所以「丢了一条结果」在日志里永远只有一行。
   */
  private async deliver(input: {
    readonly sessionId: string;
    /** 来源标签，同时是工具名：模型从消息上就认得出这是哪一把工具回来的结果 */
    readonly label: string;
    readonly content: string;
  }): Promise<void> {
    const { sessionId, label, content } = input;
    const live = this.app.sessions.get(sessionId);
    // 装配没成的那一段也是「没有 agent」；`what` 不给 —— 这一处只说一句「这条结果没送到」，
    // 装配为什么没成由叫醒它的那一条报（同一条失败报两行，读的人会以为是两件事）
    const session =
      live === undefined ? undefined : await this.app.sessions.liveIfAssembled(sessionId, live);
    if (session === undefined) {
      this.app.log.warn(
        `[async-tasks] [${label}] result could not be delivered to session "${sessionId}" (it has no agent); dropped`,
      );
      return;
    }
    try {
      session.push({ content, priority: "high", source: { kind: "system", label } });
    } catch (cause) {
      // 队列已经不收件（这一段正在被收掉、或者输入闸关着）：同样只是一条没有去处的结果
      this.app.log.warn(
        `[async-tasks] [${label}] result could not be delivered to session "${sessionId}" (${describe(cause)}); dropped`,
      );
    }
  }

  /** 把一条在途任务登记进来（`cancel` 与「会话没了」两条路都读这一张表） */
  private track(taskId: string, task: InFlight): void {
    this.inflight.set(taskId, task);
  }

  /**
   * 挂上「这一段的执行体没了就把它名下的任务收掉」那一拍。
   *
   * 挂在 `kill` / `stop` 两档事件上而不是由工具自己等：工具调用当场就返回了，此后手上没有第二个时机
   * 知道这一段已经被收掉。两个事件在 core 里先于 `Sessions.forget` 跑，所以这一刻队列已经关门
   * （推回来的结果在投递那一步被挡下来、记一行日志）。
   *
   * 一个会话只挂一次：同一段会话上先后开的多个任务共用这一份清点。收完之后把登记摘掉 —— 同一段会话
   * 被重新唤醒时（`session.wake` 造的是新的执行体）要能给新的那一个再挂一次。
   */
  private supervise(sessionId: string, agent: Agent): void {
    if (this.supervised.has(sessionId)) return;
    this.supervised.add(sessionId);
    const reap = (how: string): void => {
      this.supervised.delete(sessionId);
      const mine = [...this.inflight]
        .filter(([, task]) => task.sessionId === sessionId)
        .map(([taskId]) => taskId);
      for (const taskId of mine) this.cancel(taskId);
      if (mine.length > 0) this.app.log.warn(`[async-tasks] session "${sessionId}" ${how}: ${mine.length} task(s) cancelled`);
    };
    agent.on("stop", () => reap("stopped"));
    agent.on("kill", () => reap("killed"));
  }

  /** 下一个任务 id：两个工具共用一个序号、靠前缀区分是谁 */
  private nextId(kind: string): string {
    this.count += 1;
    return `${kind}-${this.count}`;
  }
}

/**
 * 把「这是哪一次任务」那几格并到 `commandOutputContent` 交回的那段正文上。
 *
 * 为什么不在调用处直接传 `fields`：那一格今天只在「输出超限」那一支落地，没超限那一支序列化的是命令
 * 结果本身，`fields` 一个字都不带（`builtin/commandOutput.ts` 末尾那一句）。后台任务的结果**必须**带着
 * 任务 id —— 模型要靠它对上「这是哪一次」，所以这一处自己并一次。两支都是 JSON 对象，形状因此稳定。
 */
function withEnvelope(body: string, fields: Readonly<Record<string, unknown>>): string {
  return JSON.stringify({ ...fields, ...(JSON.parse(body) as Record<string, unknown>) });
}

/** 这一次的收场：正文里要能看出是正常结束、超时被杀还是输出被截断 */
function outcomeMessage(
  result: CommandResult,
  command: string,
  timeoutMs: number | undefined,
): string {
  if (result.terminated === "timeout") {
    return `Command "${command}" was killed by its ${timeoutMs}ms timeout, together with every process it started; the output below is what it produced before that.`;
  }
  if (result.terminated === "aborted") {
    return `Command "${command}" was stopped before it finished; the output below is what it produced before that.`;
  }
  if (result.truncated) {
    return `Command "${command}" wrote more than the in-memory cap, so it was killed there and the tail of its output is lost.`;
  }
  if (result.exitCode === null) {
    return `Command "${command}" ended without an exit code; what came back is below.`;
  }
  return `Command "${command}" finished with exit code ${result.exitCode}.`;
}

