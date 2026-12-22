# AI-Zen Agents 文档

一台自己部署的 agent 宿主。它跑在你的机器上，会话、工作区、消息、附件、模型目录、设置与凭证都落在你指定的数据根里；终端与桌面客户端连上来读写，客户端断开、重启或被换掉都不带走历史。

## 三样东西

| 东西 | 是什么 | 在哪 |
|---|---|---|
| Agent 宿主 | 后台进程 `agents-host`：持有库与设置，开一条 WebSocket | 本仓 `packages/host`，包 `@ai-zen/agents-host` |
| SDK | 装配宿主用的库：域服务、插件、连接面 | 本仓 `packages/sdk`，包 `@ai-zen/agents-sdk` |
| 客户端 | 终端界面与纯 stdio 两条路，连到宿主 | 另一个仓 [`ai-zen/cli`](https://github.com/ai-zen/cli)（包 `@ai-zen/cli`） |

内核 `@ai-zen/agents-core` 只管一个 agent 的循环：队列、请求、工具调用、事件流。它不认识文件、存储、权限与配置，也不认识任何厂商的模型协议 —— 协议适配在 SDK 的模型层。SDK 把内核装成一份可用的能力集合，宿主把 SDK 装配成一个进程。中继 `@ai-zen/agents-relay`（`agents-relay`）则让远端客户端借一台有出网能力的机器接回来。

## 文档地图

| 页 | 讲什么 |
|---|---|
| [快速开始](getting-started.md) | 起一台宿主、数据根、连上它、配一个模型、说第一句话；不装宿主时嵌进自己的程序 |
| [宿主](host.md) | `agents-host` 的每个子命令与选项、后台 App、数据根与 `host.json`、凭证、升级、中继 |
| [会话](sessions.md) | 工作区与会话、模型三级解析、思考档位、上下文与记忆、两条阈值、交接、实时流、平级会话 |
| [能力](capabilities.md) | 内置工具、技能、MCP、用户工具的来源与目录；三维权限；刷新；工具更换；表单 |
| [设置](settings.md) | 两层 JSONC 设置与每一格、模型目录与端点、三级解析、凭据 |
| [插件](plugins.md) | 插件是 `App` 上的什么、内置插件清单、盘上的用户插件、最小示例 |
| [SDK](sdk.md) | 把 SDK 嵌进自己的程序：`App` 装配、插件、客户端、导出面、连接面的形状 |
| [ACP](acp.md) | `agents-host acp` 与编辑器之间的那根管道 |

## 这个仓的样子

| 包 | 一层 |
|---|---|
| `@ai-zen/agents-core` | 内核：一个 agent 的循环与事件 |
| `@ai-zen/agents-sdk` | 业务：壳（`App`）与插件（会话、工作区、定义、模型、配置、设置、素材、通知、表单、检索、凭据这些域全是插件，默认预装）、连接面 |
| `@ai-zen/agents-host` | 产品：命令行 `agents-host`、插件清单、端口与生命周期 |
| `@ai-zen/agents-relay` | 中继：把远端客户端接到宿主；只有回环允许明文 `ws://` |

仓里另有 `dev-docs/`（`TRD.md`、`PRD.md`、`LEDGER.md`、`DEVELOPING.md`），是内部账，不是使用者文档；这一套 `docs/` 面向使用者，只写看得见的行为。
