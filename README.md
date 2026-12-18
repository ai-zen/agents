# AI-Zen Agents

AI-Zen 的本机 agent 宿主：一个数据根、一台后台服务、一条 WebSocket。会话、项目、消息与素材存在一个 SQLite 库里；终端与桌面客户端在另一个仓（`ai-zen/cli`），连上来读写。

## 跑起来

不用先装，`npx` 直接拉起：

```console
$ npx -y @ai-zen/agents-host@alpha serve
serving at ws://127.0.0.1:8790 (pid 41822, data root /home/you/.ai-zen)
logs: /home/you/.ai-zen/v2/logs/app.log
```

`serve` 只做一件事：确保这份数据根上的后台服务在跑（已经在跑就说同一台已经在了），然后退出。真正干活的是它拉起来的后台进程，日志在它打印的那一行里；关掉它用 `agents-host stop`。数据根缺省 `~/.ai-zen`，`AI_ZEN_DIR` 或 `--ai-zen-dir` 换一个。其余子命令见 `agents-host --help`。

接编辑器（ACP）：

```jsonc
{ "command": "npx", "args": ["-y", "@ai-zen/agents-host@alpha", "acp"] }
```

## 这个仓里有什么

| 包 | 是什么 |
|---|---|
| `packages/core` | 内核：一个 agent 的行为 |
| `packages/sdk` | 业务：域、装配、插件、连接面 |
| `packages/host` | 宿主：数据根、端口、命令行（`agents-host`） |
| `packages/relay` | 中继：让远端客户端接回来 |

## 文档

- 从哪里读起：[`dev-docs/LEDGER.md`](dev-docs/LEDGER.md)（文档地图）
- 怎么构建、怎么跑测试：[`dev-docs/DEVELOPING.md`](dev-docs/DEVELOPING.md)
- 在本仓干活的规约：[`AGENTS.md`](AGENTS.md)

## 授权

MIT，见 [`LICENSE`](LICENSE)。
