# AI-Zen Agents

[English](README.md) | 中文

AI-Zen 的本机 Agent 宿主。宿主运行在您的机器上，将会话、工作区、消息、素材、模型目录、设置与凭据保存在您指定的数据根中，并通过 WebSocket 对外提供服务。终端与桌面客户端位于另一个仓库（[`ai-zen/cli`](https://github.com/ai-zen/cli)），连接宿主以读写这些内容。

## 功能概览

- **运行中追加消息。** Agent 正在处理时，您仍可继续输入。消息进入队列并按优先级取用：`high` 优先级消息在当前批次工具调用后的间隙取用，`low` 优先级消息在当前批次完成后取用；无需等待本轮结束，也无需手动中止。
- **后台命令。** 构建、测试等耗时命令可在后台运行，Agent 同时继续其他工作；命令结束后，其结果以一条新消息返回对话。
- **多 Agent 协作。** 会话可以创建子会话执行独立任务，也可以向已有会话发送消息。配合不同的助手定义，可以构建 Router / Worker 式的「SuperAgent」结构。
- **前缀缓存效率。** 设计以命中前缀缓存为核心：已发送的历史不会被改写，工具与 MCP 定义也不会使上下文过度膨胀。
- **工具、技能与权限。** Agent 通过工具、SKILL 与 MCP 扩展能力。权限按维度（工具、技能、MCP）分别声明 `allow` / `deny`；无权限的工具不会进入模型的能力清单，而非在调用后才被拒绝。
- **MCP 渐进式披露。** MCP 服务器的工具不会逐个进入能力清单，而是通过 `load_mcp`（连接服务器并读取其工具清单）、`call_mcp_tool`（调用工具）以及资源与任务工具按需使用，避免将全部 MCP 定义放入上下文。
- **上下文交接。** 当上下文超过交接阈值时，会在会话空闲时撰写一份交接文档——目标、当前状态、已完成与未完成事项、关键决策、限制、变更的文件与后续步骤——随后在新的上下文中继续，原对话保存为存档会话。该文档可以审计、可以提交至 Git，也可以由任意编程 Agent 接续使用。
- **交互与 stdio 模式。** 可在交互式客户端中进行完整对话，也可通过 stdio 模式提出一次性问题，并将输出重定向至其他程序。

## 快速开始

宿主以命令行程序形式发布，无需预先全局安装，可通过 `npx` 启动：

```console
$ npx -y @ai-zen/agents-host@alpha serve --port 8790
serving at ws://127.0.0.1:8790 (pid 41822, data root /home/you/.ai-zen)
logs: /home/you/.ai-zen/v2/logs/app.log
```

`serve` 会检查该数据根上的宿主是否已在运行；若未运行则启动后台进程，随后退出。实际提供服务的是该后台进程，其输出写入最后一行所示的日志文件。如需停止，请执行 `agents-host stop`。数据根依次按 `--ai-zen-dir`、环境变量 `AI_ZEN_DIR`、`~/.ai-zen` 确定。其余子命令可通过 `agents-host --help` 查看。

如需在支持 ACP 的编辑器中使用，请将以下命令填入编辑器的 ACP 配置：

```json
{
  "command": "npx",
  "args": ["-y", "@ai-zen/agents-host@alpha", "acp"]
}
```

## 仓库结构

| 包 | 说明 |
|---|---|
| `packages/core` | 内核：单个 Agent 的循环与事件 |
| `packages/sdk` | 业务层：基础框架（`App`）、插件与连接接口 |
| `packages/host` | 产品层：`agents-host` 命令行、插件清单、端口与生命周期 |
| `packages/relay` | 中继：将远端客户端接入宿主；明文 `ws://` 仅允许回环地址 |

## 文档

- 使用者：[`docs/zh/index.md`](docs/zh/index.md) —— 快速开始、宿主、会话、能力、设置、插件、SDK、ACP
- 开发者：[`dev-docs/LEDGER.md`](dev-docs/LEDGER.md)（文档地图）、[`dev-docs/TRD.md`](dev-docs/TRD.md)（设计）、[`dev-docs/DEVELOPING.md`](dev-docs/DEVELOPING.md)（构建与测试）
- 参与贡献：[`AGENTS.md`](AGENTS.md)

## 许可

MIT，见 [`LICENSE`](LICENSE)。
