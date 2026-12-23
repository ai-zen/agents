# AI-Zen Agents 文档

AI-Zen Agents 是一套自托管的 Agent 宿主。宿主运行在您的机器上，会话、工作区、消息、附件、模型目录、设置与凭证均保存在您指定的数据根中；终端与桌面客户端连接宿主进行读写，客户端断开、重启或更换都不会导致历史记录丢失。

## 按角色查阅

| 您需要的 | 建议阅读 |
|---|---|
| 在本机启动宿主并完成首次对话 | [快速开始](getting-started.md) |
| 部署、停止、升级宿主或配置远程接入 | [宿主](host/index.md) |
| 管理会话、模型、记忆与自动交接 | [会话](sessions/index.md) |
| 添加工具、技能、MCP，或限制 Agent 权限 | [能力](capabilities/index.md) |
| 修改偏好设置、助手定义或模型目录 | [设置](settings/index.md) |
| 编写插件、嵌入 SDK 或接入编辑器 | [扩展](plugins/index.md) |

## 组成部分

| 组成部分 | 说明 | 位置 |
|---|---|---|
| Agent 宿主 | 后台进程 `agents-host`：持有数据库与设置，对外提供一个 WebSocket 服务 | 本仓库 `packages/host`，包 `@ai-zen/agents-host` |
| SDK | 用于装配宿主的库：域服务、插件与连接接口 | 本仓库 `packages/sdk`，包 `@ai-zen/agents-sdk` |
| 客户端 | 终端界面与纯 stdio 两种方式，用于连接宿主 | 另一个仓库 [`ai-zen/cli`](https://github.com/ai-zen/cli)（包 `@ai-zen/cli`） |

内核 `@ai-zen/agents-core` 仅负责单个 Agent 的循环：队列、请求、工具调用与事件流。内核不涉及文件、存储、权限与配置，也不涉及任何厂商的模型协议——协议适配位于 SDK 的模型层。SDK 将内核组装为一套可用的能力集合，宿主则将 SDK 装配为一个进程。中继 `@ai-zen/agents-relay`（`agents-relay`）用于让远端客户端通过一台具备出网能力的机器接入宿主。

## 仓库结构

| 包 | 职责 |
|---|---|
| `@ai-zen/agents-core` | 内核：单个 Agent 的循环与事件 |
| `@ai-zen/agents-sdk` | 业务层：基础框架（`App`）与插件（会话、工作区、定义、模型、配置、设置、素材、通知、表单、检索、凭据等域均以插件形式提供，默认预装），以及连接接口 |
| `@ai-zen/agents-host` | 产品层：命令行 `agents-host`、插件清单、端口与生命周期管理 |
| `@ai-zen/agents-relay` | 中继：将远端客户端接入宿主；明文 `ws://` 仅允许回环地址 |

仓库中另有 `dev-docs/`（`TRD.md`、`PRD.md`、`LEDGER.md`、`DEVELOPING.md`），属于内部文档，并非使用者文档；本套 `docs/` 面向使用者，仅描述可见行为。
