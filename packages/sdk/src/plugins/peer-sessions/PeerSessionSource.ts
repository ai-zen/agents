/**
 * `session-peers` 来源：会话域自带的那四把工具。它们属于会话域，不属于「这台宿主装了哪些出厂
 * 工具」，所以装配把它们放在同一道筛里（`builtinSource` 那一份才是宿主的出厂名单）。
 *
 * 登记这一份的是 `plugins/peer-sessions` 那一颗插件（见同目录的 `index.ts`）：一个不想让 agent
 * 互相开会话的宿主不装它，四把工具就不存在 —— 模型看不见名字，而不是看见了再被权限拒掉。
 *
 * 四把为什么在装配里走一遍：形态要能摘（一次性执行体四把都没有，见 `workspace/Assembly.ts`；
 * 子会话那一支 2026-12-19 起一条都不摘）、权限要能禁、模型要能限（收不了图这一个维度与它们无关，但同一套筛法
 * 不该有第二个入口）。工具本身是现成的实例：它们没有按目录的状态，目录每次调用由内核给
 * （`ToolCallContext.cwd`），一台宿主一份就够。
 * 这里会出什么错：在 `candidates` 里现造工具，一次装配会把没放行的那几个也造一遍；或者把名字
 * 抄在另一个文件里，摘除与登记两头各写一份字面量，改一处另一处静默失效。
 */
import type { Tool } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { Candidates, Source } from "../../modules/workspace/Sources.js";
import { createPeerSessionTools } from "./peerSessionTools.js";

/**
 * 这个来源需要根上的哪一格：会话域。
 * 工具拿到的是根上的 `sessions`，所以「这台宿主没有会话域」应当在装配那一道就说出来，而不是等到
 * 模型调了才发现。
 */
export type PeerSessionDeps = Pick<App, "sessions">;

/** 一台宿主一份：它在 `App` 构造里登记一次 */
export function peerSessionSource(app: PeerSessionDeps): Source {
  return new PeerSessionSource(app);
}

class PeerSessionSource implements Source {
  readonly id = "session-peers";
  private instances: readonly Tool[] | undefined;

  constructor(private readonly app: PeerSessionDeps) {}

  /** 这一批是静态的：不连服务器、不读目录，发现这一步没有事可做 */
  async discover(): Promise<void> {}

  candidates(): Candidates {
    return this.list.map((tool) => ({
      name: tool.name,
      dimension: "tools",
      tool,
      requires: "sessions",
    }));
  }

  /** 只造过了三道筛的那几个，按 `names` 的次序交回 */
  instantiate(ctx: { readonly names: readonly string[] }): readonly Tool[] {
    const byName = new Map(this.list.map((tool) => [tool.name, tool]));
    const chosen: Tool[] = [];
    for (const name of ctx.names) {
      const tool = byName.get(name);
      if (tool !== undefined) chosen.push(tool);
    }
    return chosen;
  }

  private get list(): readonly Tool[] {
    this.instances ??= createPeerSessionTools(this.app.sessions);
    return this.instances;
  }
}
