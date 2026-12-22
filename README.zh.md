# AI-Zen Agents

[English](README.md) | 中文

AI-Zen 的本机 agent 宿主。它在你的机器上运行，把会话、项目、消息与素材保存在一个本地数据库里，并通过 WebSocket 提供服务；终端与桌面客户端在另一个仓库（[`ai-zen/cli`](https://github.com/ai-zen/cli)），连上它来读写这些内容。

## 它能帮你做什么

- **随时插话。** Agent 正在处理时你仍然可以提交输入：消息进排队区，由它在合适的时机取用，不必等这一轮结束，也不必手动中止。
- **后台命令。** 构建、测试这类耗时的命令可以放到后台跑，它继续做别的事；命令结束时结果作为一条新消息回到对话里。
- **多 Agent 协作。** 一段会话可以派出子会话接手一件独立的事，也可以给另一段常驻会话递话；配上不同的助手定义就能搭出 Router / Worker 这类「SuperAgent」结构。
- **缓存友好。** 整套设计围绕前缀缓存的命中率：不改已经发出去的历史，也不让工具与 MCP 的定义把上下文撑大。
- **工具、技能与权限。** Agent 通过工具、SKILL 与 MCP 扩展。权限按维度（工具、技能、MCP）写 allow / deny；没有权限的工具根本不会出现在模型的能力清单里，而不是调用之后才被拒。
- **MCP 也是渐进式披露。** 清单里只有一个 `load_mcp`：需要时才连那台服务器、取回它的工具清单，再用 `call_mcp_tool` 调用，不必把所有 MCP 的定义都塞进上下文。
- **上下文快满时自动交接。** 它会在空闲时写一份交接文档——目标、现状、做完与没做的、关键决定、限制、改过的文件、下一步——然后换一份干净的上下文继续，旧对话保存成另一段会话。那份文档可以审计、可以提交进 Git，换任何编程智能体都能接着做。
- **两种用法。** 交互界面里充分对话；或者用 stdio 模式一次性问答，把结果重定向给别的程序。

## 开始使用

宿主以单个可执行文件发布，不需要预先安装，用 `npx` 直接启动：

```console
$ npx -y @ai-zen/agents-host@alpha serve --port 8790
serving at ws://127.0.0.1:8790 (pid 41822, data root /home/you/.ai-zen)
logs: /home/you/.ai-zen/v2/logs/app.log
```

`serve` 会检查这个数据根上的宿主服务是否已在运行，没有就启动一个，随后自己退出。真正提供服务的是那个后台进程，它的输出记在最后一行给出的日志文件里。要停掉它，执行 `agents-host stop`。数据根默认位于 `~/.ai-zen`，可以用 `AI_ZEN_DIR` 环境变量或 `--ai-zen-dir` 参数指定别处。其余子命令见 `agents-host --help`。

要在支持 ACP 的编辑器里使用，把这个命令填进编辑器的 ACP 配置即可：

```json
{
  "command": "npx",
  "args": ["-y", "@ai-zen/agents-host@alpha", "acp"]
}
```

## 仓库结构

| 包 | 说明 |
|---|---|
| `packages/core` | 内核：单个 agent 的行为 |
| `packages/sdk` | 业务：各领域模型、装配、插件与连接层 |
| `packages/host` | 宿主：数据根、端口、命令行（`agents-host`） |
| `packages/relay` | 中继：让远程客户端连回本机宿主 |

## 文档

- 给使用者：[`docs/zh/index.md`](docs/zh/index.md) —— 快速开始、宿主、会话、能力、设置、插件、SDK、ACP
- 给开发者：[`dev-docs/LEDGER.md`](dev-docs/LEDGER.md)（文档地图）、[`dev-docs/TRD.md`](dev-docs/TRD.md)（设计）、[`dev-docs/DEVELOPING.md`](dev-docs/DEVELOPING.md)（构建与测试）
- 参与开发：[`AGENTS.md`](AGENTS.md)

## 许可

MIT，见 [`LICENSE`](LICENSE)。
