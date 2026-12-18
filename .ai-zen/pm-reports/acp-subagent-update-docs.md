# `subagent_update` 落点之后 `TRD.md` §17.2 要改的那几处（只列不改）

- 2026-12-18，对应提交：下一条（`acp/subagents.ts` 那一笔）
- 本件只列，`dev-docs/**` 由 PM 改。

## 1. 「不做」那一列：删掉 `subagent_update`（理由写错了，不是「没有对应物」）

现在（上一笔之后应是）最后一项：`subagent_update`（我们的子代理不是 ACP 的子会话）。

删掉这一项。理由：ACP 那一条说的是 **child session**，我们的对应物是**子会话** ——
`plugins/peer-sessions` 的 `create_session` 开出来的那些会话行（`Sessions.create` 收 `lineage`，
一张真会话行）。`plugins/subagents` 那些一次性执行体（`lifetime: "one-shot"`、不进表、没有行）确实
对不上，但那是另一件事；「子代理工具」不等于「子会话」。

## 2. 「做」那一列：加一颗 `subagent_update`

建议加在 `usage_update` 那一颗后面：

> - `subagent_update`：这一段的**子会话**（`lineage === 这一段会话 id` 的那些会话行）出现、变了、被删时
>   各报一条。`sessionId` 是子会话自己的行 id（我们的行 id 就是 ACP 的 sessionId，不另造映射表）、
>   `title` 是那一行的 `name`、`cwd` 是它那个项目的目录（`WorkspaceRow.cwd`，认不出来就不带）、`state`
>   是它此刻那一档（活物在：`working` → `running`、`idle` → `idle`、`pending` → `_pending`；没有活物
>   （没唤醒 / 被关 / 装配没成）报 `unknown`；行被删报 `state: null`，即撤掉当前那份报告）。逐格与
>   上一次相同不重发。只报「在跑 / 闲着 / 看不到了」—— 子会话内部的活动这一层看不到，不拿父会话的
>   `tool_call_update` 去冒充它。落点 `packages/sdk/src/acp/subagents.ts`（`SubagentStates` /
>   `subagentUpdateOf` / `subagentGoneOf`）+ `acp/agent.ts` 的 `rowChanged` / `reportChildren` /
>   `reportChild`（`Sessions.watchRows` 那一声 + `Sessions.viewOf` 现读）。

## 3. 顺带：`plugins/subagents`（子代理工具）那一条要不要在 §17.2 里留一句

**都不用**：它从来不是 ACP 的一个变体，§17.2 里点它反而把两件事混在一起。等仓主裁完「摘不摘子代理
工具」那一笔，再在别处说（那一笔的文档清单单列）。
