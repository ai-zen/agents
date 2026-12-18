# AI-Zen Agents

AI-Zen 的本机 agent 宿主。它在你的机器上运行，把会话、项目、消息与素材保存在一个本地数据库里，并通过 WebSocket 提供服务；终端与桌面客户端在另一个仓库（[`ai-zen/cli`](https://github.com/ai-zen/cli)），连上它来读写这些内容。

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
