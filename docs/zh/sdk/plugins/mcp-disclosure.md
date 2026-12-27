---
title: MCP 渐进式披露
description: 以动画演示 MCP 的渐进式披露：上下文只放运行时工具与服务器枚举，连接与清单按需取回，用完续期、闲置收回
locale: zh
---

# MCP 渐进式披露

MCP 服务器可能各自带几十个工具，若把全部工具描述一次性放入上下文，会占用大量篇幅。AI-Zen 对 MCP 采用渐进式披露：模型上下文中始终只有五个运行时工具与一段服务器枚举（服务器名 + 一行摘要），连接、清单与调用结果都在模型发出请求之后才进入上下文，闲置的连接会被收回。下面的动画按六个步骤演示该过程。

<McpDisclosureAnimation lang="zh" />

## 动画对应的实际行为

动画中的数量与工具名仅为示意，实际值以连接的服务器为准。各步骤与真实实现的对应关系如下。

| 动画步骤 | 实际行为 |
|---|---|
| 占位（步骤 1） | 进入上下文的只有 `load_mcp`、`call_mcp_tool`、`read_mcp_resource`、`get_mcp_task_result`、`cancel_mcp_task`；服务器在 `load_mcp` 的 `server` 参数说明与 `enum` 中以名称 + 一行摘要出现，服务器自己的工具不进入上下文。`permissions.mcps` 与 `permissions.tools` 决定哪些服务器与工具可见。 |
| 按需连接（步骤 2） | 模型调用 `load_mcp` 之后才建立连接；同一连接的并发调用共用同一次建连。 |
| 清单进入上下文（步骤 3） | `include_manifest` 不为 `false` 时，返回 `{ tools, resources, skills? }`。 |
| 续期（步骤 4–5） | 每次工具调用与命中已有清单都会重置空闲计时；清单已在上下文中时，`include_manifest: false` 只返回数量。 |
| 收回（步骤 6） | 空闲后连接断开：`stdio` 30 分钟，`http` 与 `sse` 5 分钟；工作区刷新时，已移除或定义发生变化的服务器也会断开。 |

## 同一模式下的技能

技能遵循同一模式：技能清单只出现在 `load_skill` 的参数说明与 `enum` 中（同样为名称 + 一行摘要），只有被调用的技能正文才进入上下文。

## 参阅

- [MCP](mcp.md)：MCP 插件的运行时工具、配置路由与连接行为。
- [技能](skills.md)：`load_skill` 与技能目录。
- [能力概览与权限](../../host/guide/capabilities.md)：MCP 配置层与权限判定。
