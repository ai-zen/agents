/**
 * 插件包：扫盘闸（`onToolStart`）。模型调 `exec` / `async_exec` / `spawn` 时看一眼那条命令，
 * 拦两种会把这一台机器读垮的写法（判据只有一处：`verdict.ts` 的 {@link scanVerdictOf}）。
 *
 * 它只占 `TRD.md` §6.1 四样口里的「干预」那一列：不 `provide`、不 `routes.register`、不 `on`。
 * 拦的是 `toolStart` 那一档 —— 内核问「这个工具是否开始执行」，中间件交回一个字符串即是拒
 * （`DENIABLE_HOOKS`），而那个字符串会成为**那条 tool 消息的正文**回给模型（内核那一支写着
 * `result.content = denied`），所以模型读到它就能自己把命令改对；内核另报一条 `denied` 事实，
 * 不当失败。
 *
 * 软拒的后果写在别处、这里只提一句：`tool-start` 不发（被拒的那一次调用没跑过），`tool-end` 也不发。
 * 拒与不拒只看眼前这一条命令，不记「这一段拒过什么」—— 同一条命令再写一遍还是拒。
 *
 * 三个实参：工具名、参数、基准目录（这一段会话的 `cwd`，由内核按会话行算好，不是宿主进程的当前
 * 目录）。所以这个中间件不读盘、不问根，它把这三样原样递给 {@link scanVerdictOf}。
 */
import { isAbsolute, join } from "node:path";

import type { ToolHookContext } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { scanVerdictOf } from "./verdict.js";

export { ALLOW_NODE_MODULES, scanVerdictOf } from "./verdict.js";
export type { ScanVerdict } from "./verdict.js";

export const scanGuard: Plugin = {
  id: "scan-guard",
  install(app: App): void {
    app.pipeline("toolStart").use(async (ctx, next) => {
      const denied = verdictOfCall(ctx);
      // 没意见就交给下一道：不调 `next()` 是短路，这一档到此为止，别处登记的中间件就不跑了
      if (denied === undefined) return await next();
      return denied;
    });
  },
};

/**
 * 一次工具调用的判决：工具名、参数、基准目录三样递给 {@link scanVerdictOf}。
 *
 * 基准目录读的是内核解析好的那一格（`toolCall.cwd`），另外两把工具自己还带一格 `cwd` 参数 ——
 * `async_exec` / `spawn` 把命令跑在那个目录里，所以跟着它走一次：不跟的话
 * `async_exec {command: "find . -name x", cwd: "/home"}` 里的 `.` 看起来是本会话目录，而它实际扫的是
 * `/home`。`exec` 没有那一格参数，命令就跑在 `toolCall.cwd` 里。
 *
 * 参数读的是 `parsedArgs`（内核解析好的那一份）：这里不再自己 `JSON.parse` 一遍，那是第二处判据，
 * 而在坏 JSON 上两处只会给出不同的答案。解析失败时 `parsedArgs` 是 `undefined`，{@link scanVerdictOf}
 * 认不出命令即放行，那条 tool 消息的正文由内核写成「参数解析错误」。
 */
function verdictOfCall(ctx: ToolHookContext): string | undefined {
  const call = ctx.toolCall;
  const name = call.tool?.name ?? "";
  return scanVerdictOf(name, call.parsedArgs, baseDirOf(call.cwd, call.parsedArgs));
}

/** 命令实际跑在哪个目录：`async_exec` / `spawn` 那一格 `cwd` 参数给了就按它解析，没给就是会话那一格 */
function baseDirOf(cwd: string, args: unknown): string {
  if (typeof args !== "object" || args === null) return cwd;
  const given = (args as { cwd?: unknown }).cwd;
  if (typeof given !== "string" || given === "") return cwd;
  return isAbsolute(given) ? given : join(cwd, given);
}
