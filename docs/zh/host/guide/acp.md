---
title: 编辑器接入（ACP）
description: "在支持 ACP 的编辑器中接入宿主：配置 JSON、agents-host acp 的工作方式、可用会话操作与单目录限制"
locale: zh
---

# 编辑器接入（ACP）

本页说明如何让支持 ACP（Agent Client Protocol）的编辑器接入本宿主：编辑器需要写入的配置、`agents-host acp` 做了什么、可以使用哪些会话操作，以及哪些请求会被拒绝。协议对应关系与插件细节见 [ACP 插件参考](../../sdk/plugins/acp.md)。

## 编辑器配置

在编辑器的 ACP（或「外部 Agent」）配置中写入启动命令：

```json
{
  "command": "npx",
  "args": ["-y", "@ai-zen/agents-host@alpha", "acp"]
}
```

使用其他数据根时追加参数：

```json
{
  "command": "npx",
  "args": ["-y", "@ai-zen/agents-host@alpha", "acp", "--ai-zen-dir", "/path/to/data-root"]
}
```

编辑器按 stdio 与该命令通信，每行一份 JSON（ndjson）。`acp` 子命令只接受 `--ai-zen-dir`。

## `agents-host acp` 的工作方式

1. 确保该数据根上的 App 正在运行；未运行时以 `--port 0` 启动后台 App，日志仍写入 `<数据根>/v2/logs/app.log`。
2. 读取本机令牌 `<数据根>/v2/run/token`，连接该 App。
3. 创建一条连接（一个 `connection_id`），订阅 `acp.attach { connection_id }`，把宿主发出的 ACP 帧逐行写到 stdout。
4. 读取 stdin 的每一行，非空行经 `acp.frame { connection_id, frame }` 原样提交给宿主。
5. stdin 关闭时取消订阅并关闭连接。

因此 `acp` 自身不解析协议，只负责转发：会话、模型、工具与表单都由 App 处理。本机令牌只在该 App 监听回环地址时写入，`acp` 也依赖该文件；以 `--host 0.0.0.0` 或 `--public` 启动的 App 不会写入令牌文件，此时命令会输出 `Cannot present an app token: "<路径>" holds none`。编辑器接入请使用默认监听地址的 App。

## 可用的会话操作

| ACP 请求 | 宿主处理 |
|---|---|
| `initialize` | 报告版本与能力 |
| `session/new` | 以请求中的 `cwd` 执行 `workspace.ensure`，创建会话并唤醒它，返回会话 id 与可切换的配置项 |
| `session/list` | 按 `cwd` 过滤，列出该工作区的会话 |
| `session/prompt` | 把请求中的文本与图片作为一条消息投递，返回消息 id，并跟随该会话的更新流 |
| `session/resume` / `session/close` / `session/delete` | 会话的唤醒、关闭与删除 |
| `session/setTitle` | 修改会话名称（`session.rename`） |
| `session/setConfigOption` | 切换模型与思考档位（`session.setModel`） |
| `session/cancel`（通知） | 中断该会话正在进行的请求（`session.cancel`） |

模型清单取自 `<数据根>/v2/models.json` 的模型目录，因此编辑器中可选的模型与目录中的一致；思考档位按模型的声明提供。

## 单目录限制

一个会话只属于创建它时所在的那个目录。带 `additionalDirectories` 的 `session/new` 与 `session/resume` 会被明确拒绝（协议错误 `-32602`），不会创建任何会话；文案随宿主设置项 `language` 给出，英文为 `Cannot create a session: this host has no extra workspace roots, a session belongs to the one directory it was made in (it was given <N> additionalDirectories)`（`session/resume` 对应 `Cannot resume a session: …`）。带 `mcp_servers` 的请求同样被拒绝（`Cannot create a session: this host connects to no MCP servers, it cannot take the <N> it was given`）：MCP 服务器由宿主侧的配置文件提供，不从编辑器请求中接收；需要为工作区添加 MCP 时，请按[能力概览与权限](./capabilities.md)修改 `<项目>/.ai-zen/mcp.json` 或 `<数据根>/v2/mcp.json`。

## 与其他客户端共用会话

编辑器中的会话与终端、桌面客户端看到的是同一批：历史保存在同一个数据库中，在编辑器中创建的会话会出现在会话列表中，在终端中创建的会话也可以由编辑器继续。

- 在终端或桌面端关闭、删除的会话，编辑器在下一次查询会话列表时不再看到。
- 会话的模型、思考档位与名称在任一客户端修改后，其他客户端同样生效。
- 编辑器发起的请求与其他客户端一样受权限与工具清单约束。

若您使用的客户端通过 WebSocket 上的 tRPC 接口连接宿主，则与 ACP 无关；只有编辑器按 ACP 协议接入时才需要本页功能。未安装 `AcpPlugin` 的自建宿主没有这两条路由（调用返回 `procedure-missing`），`agents-host` 默认已装配该插件。
