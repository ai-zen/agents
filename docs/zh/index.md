# AI-Zen Agents 文档

AI-Zen Agents 是一套自托管的 Agent 宿主。宿主运行在您的机器上，会话、工作区、消息、附件、模型目录、设置与凭证均保存在您指定的数据根中；终端与桌面客户端连接宿主进行读写，客户端断开、重启或更换都不会导致历史记录丢失。

文档**按包组织**，每个包分为「使用文档」（按任务说明怎么用）与「API 参考」（列出接口、字段、默认值与错误码）。首次使用请先阅读[快速开始](getting-started.md)。

## 按包查阅

| 包 | 职责 | 使用文档 | API 参考 |
|---|---|---|---|
| `@ai-zen/agents-core` | 内核：在自有程序里运行单个 Agent | [agents-core 使用文档](core/guide.md) | [agents-core API 参考](core/reference.md) |
| `@ai-zen/agents-sdk` | 宿主侧业务能力：会话、工作区、模型、能力、插件、连接接口 | [agents-sdk 使用文档](sdk/guide.md) | [agents-sdk API 参考](sdk/reference.md) |
| `@ai-zen/agents-host` | 命令行与产品装配：后台 App、数据根、多客户端接入 | [agents-host 使用文档](host/guide/index.md) | [agents-host API 参考](host/reference.md) |
| `@ai-zen/agents-relay` | 中继：让远端客户端通过出网机器接入宿主 | [agents-relay 使用文档](relay/guide.md) | [agents-relay API 参考](relay/reference.md) |

客户端（终端界面与 stdio 模式）位于另一个仓库 [`ai-zen/cli`](https://github.com/ai-zen/cli)。

## 按需求导航

| 您想做什么 | 请阅读 |
|---|---|
| 在本机启动宿主并完成第一次对话 | [快速开始](getting-started.md) |
| 部署、停止、升级宿主，配置访问令牌或中继 | [agents-host 使用文档：部署与运维](host/guide/index.md) |
| 管理会话、模型、记忆与自动交接 | [agents-host 使用文档：会话](host/guide/sessions.md) |
| 添加工具、技能、MCP，或限制 Agent 权限 | [agents-host 使用文档：能力](host/guide/capabilities.md) |
| 修改设置、助手定义或模型目录 | [agents-host 使用文档：配置](host/guide/settings.md) |
| 在支持 ACP 的编辑器中接入宿主 | [agents-host 使用文档：编辑器接入](host/guide/acp.md) |
| 在自有程序中运行单个 Agent | [agents-core 使用文档](core/guide.md) |
| 嵌入宿主、编写插件、连接宿主 | [agents-sdk 使用文档](sdk/guide.md) |
| 查阅每个内置插件的接口 | [agents-sdk 插件参考](sdk/plugins/index.md) |
| 部署中继 | [agents-relay 使用文档](relay/guide.md) |

## 仓库结构

| 包 | 目录 |
|---|---|
| `@ai-zen/agents-core` | `packages/core` |
| `@ai-zen/agents-sdk` | `packages/sdk` |
| `@ai-zen/agents-host` | `packages/host` |
| `@ai-zen/agents-relay` | `packages/relay` |

仓库中另有 `dev-docs/`（`TRD.md`、`PRD.md`、`LEDGER.md`、`DEVELOPING.md`），属于内部文档，并非使用者文档；本套 `docs/` 面向使用者，仅描述可见行为。
