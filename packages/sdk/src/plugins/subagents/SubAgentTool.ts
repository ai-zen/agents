/**
 * 把一条子代理造成一把工具：`AgentToolLazy` 负责「调它的时候才造执行体」，这里负责造那一个。
 *
 * 造出来的子执行体是一个一次性执行体：`lifetime: "one-shot"`，装配按 `shape: "subagent"` 走，
 * 跑完就散。`AgentToolLazy` 会替它把模板里的 `{{参数名}}` 注入好，再把 `runOnce()` 跑到底、
 * 把最后一条回话交回给父模型。
 *
 * 三处与「一段会话」不一样，逐条写清：
 *
 * 1. **模型**：子代理自己绑了 `modelId` 就用那一台；没绑就跟父级用同一台模型、同一份参数 ——
 *    不是「解析一遍再落到全局默认」，那样父子会静默地跑在不同模型上（旧版同一条，
 *    `subagents/subAgentTools.ts` 的 `buildAgent`）。
 * 2. **权限**：它自己那一份四维权限说了算，不看父的（父放行的东西不是子代理也能用）。
 * 3. **工具**：按 `subagent` 那一形态装配，再把**它自己**从名单里摘掉 —— 不摘的话，一份写了
 *    `subagents: { allow: ["*"] }` 的定义会调到自己身上，一路递归下去。
 */
import { Agent, AgentToolLazy, type Tool } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { assetTransportHooks } from "../../asset/transport.js";
import { modelById } from "../../models/resolveModel.js";
import { hardLineOf } from "../guard/hardLine.js";
import { assemble } from "../../workspace/Assembly.js";
import type { SubAgent } from "./SubAgent.js";

/** 造这一条子代理的那把工具。`app` 与 `sub` 由来源在装配那一刻定死 */
export function subAgentTool(app: App, sub: SubAgent): Tool {
  return new AgentToolLazy({
    function: {
      name: sub.function.name,
      description: sub.function.description,
      parameters: sub.function.parameters as unknown as AgentToolLazy["parameters"],
    },
    messages: sub.messages,
    buildAgent: async (_args, ctx) => {
      const parent = ctx.agent;
      // 自己绑了模型的那一支由 `modelById` 现造一台：出网标识也跟着另起一串（`resolveModel` 里没给就
      // 现造）—— 子代理带的是自己那份上下文，拿父会话那一串去报请求，服务方的路由与前缀缓存都会
      // 指错地方（旧版 `subAgentTools.ts:51-57`）。跟着父那一台跑的那一支用的是父的模型实例，标识
      // 也就跟着父那一串（旧版 `:59-68` 复用 `parent.model`，同一件事）。
      const own =
        sub.modelId === null
          ? undefined
          : modelById(app, sub.modelId, `子代理「${sub.id}」绑定的那台模型`, null);
      const model = own?.model ?? parent.model;
      const params = own?.params ?? parent.params;

      const assembly = assemble(app, {
        cwd: ctx.cwd,
        model: model.declaration,
        permissions: sub.permissions,
        shape: "subagent",
      });

      const strategies = app.settings.scoped({ cwd: ctx.cwd }).interruptStrategies();
      const child = new Agent({
        id: sub.id,
        model,
        params,
        // 自己那把要从名单里摘掉：调用链是「父 → 子 → 孙」，不是「子 → 子」
        tools: assembly.tools.filter((tool) => tool.name !== sub.function.name),
        cwd: ctx.cwd,
        lifetime: "one-shot",
        abortedMessageStrategy: strategies.message,
        abortedToolRoundStrategy: strategies.toolRound,
        abortedToolRoundReason: strategies.toolRoundReason,
      });
      // 防护线那一格是模块认领的定义扩展（`TRD.md` §4.2）：`undefined` 是那一颗没装、这一份定义上
      // 没有那一格 —— 没有那一格就没有这条线，不拿一个数让它看起来有
      const guardLine = sub.guardThreshold;
      if (guardLine !== undefined) {
        child.use(hardLineOf(guardLine, app.translator.at({ cwd: ctx.cwd })));
      }
      child.use(assetTransportHooks(app));
      return child;
    },
  });
}
