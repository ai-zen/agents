# AI-Zen Agents

AI-Zen 的本机 agent 宿主。它在你的机器上运行，把会话、项目、消息与素材保存在一个本地数据库里，并通过 WebSocket 提供服务；终端与桌面客户端在另一个仓库（[`ai-zen/cli`](https://github.com/ai-zen/cli)），连上它来读写这些内容。

## 为什么用它

终端里的 coding agent 多半是「一个进程带一段会话」：关掉窗口，正在跑的事就停了；换个入口（编辑器、另一台机器、脚本）就得从头再说一遍。

这里把 agent 放进一台常驻的宿主：

- **会话比客户端活得久。** 宿主在后台运行，关掉终端或编辑器，历史、排队中的消息和正在跑的工作都还在；重新打开接着看。
- **多个入口共用同一段会话。** 终端界面、ACP 编辑器与脚本可以同时连着同一台宿主，读到的是同一份历史。
- **消息可以从任何地方投进来。** `agents-host send`、会话之间的互相投递、定时器投进来的话都落在同一个持久化的收件箱里：忙时排队，不丢。
- **数据留在自己机器上。** 会话、消息与素材存成数据根里的一个 SQLite 库；端点和密钥由你自己配置。
- **能从别的机器连回来。** 经中继（`wss://`）或 `--public` 暴露，配上令牌即可远程使用同一台宿主。

只问一次就走的话，用客户端的一次性调用也可以：`ai "这个仓库用了哪些构建脚本"` 走 stdio，答案写到 stdout，不打开界面。

## 开始使用

宿主以单个可执行文件发布，不需要预先安装，用 `npx` 直接启动：

```console
$ npx -y @ai-zen/agents-host@alpha serve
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

- 文档索引：[`dev-docs/LEDGER.md`](dev-docs/LEDGER.md)
- 构建与测试：[`dev-docs/DEVELOPING.md`](dev-docs/DEVELOPING.md)
- 参与开发：[`AGENTS.md`](AGENTS.md)

## 许可

MIT，见 [`LICENSE`](LICENSE)。
