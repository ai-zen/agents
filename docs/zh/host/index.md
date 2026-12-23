# 宿主

`agents-host` 是本仓库提供的命令行程序，用于部署与运维 Agent 宿主。日常使用只需掌握以下命令：

| 场景 | 命令 | 详见 |
|---|---|---|
| 启动宿主（已在运行时不重复启动） | `agents-host serve --port 8790` | [运行环境](runtime.md) |
| 停止宿主 | `agents-host stop` | [运行环境](runtime.md) |
| 向会话发送一条消息 | `agents-host send --session <id或名称> -- "内容"` | [运行环境](runtime.md) |
| 管理访问令牌 | `agents-host token create / list / revoke` | [运行环境](runtime.md) |
| 接入远端客户端 | `agents-host serve --relay wss://…` | [中继](relay.md) |
| 升级宿主 | 由客户端调用，见 `/upgrade` | [升级](upgrade.md) |

首次使用请从[快速开始](../getting-started.md)开始。

## 角色与子命令

`agents-host` 的角色分为 `serve` 与 `app`：`serve` 负责启动宿主（确保该数据根上的 App 正在运行，随后退出），`app` 是实际提供服务的后台进程（持有数据库、会话、端口与凭证）。其余子命令均建立在这两个角色之上。

```
usage: agents-host <command> [options]
```

| 子命令 | 作用 |
|---|---|
| `serve` | 确保该数据根上的 App 正在运行；若已在运行则提示并以退出码 0 结束 |
| `stop` | 关闭该数据根上的 App（依次查找 `app.lock` 与 `host.json`，再通过本机令牌调用 `host.shutdown`） |
| `send` | 向指定会话发送一条消息，并输出一行 JSON：`{ sessionId, messageId }` |
| `acp` | 在当前 stdio 上提供 ACP 协议（见 [ACP](../acp.md)） |
| `token create\|list\|revoke` | 创建、列出、撤销访问令牌 |
| `version` | 输出宿主版本 |
| `app` | App 本体（内部子命令，由 `serve` / `send` / `acp` 启动，不在用法说明中列出） |
| `--help` | 输出用法并以退出码 0 结束 |

第一个参数为子命令；若省略或以 `-` 开头，则按 `serve` 处理（例如 `agents-host --port 8791` 等价于 `serve --port 8791`）。`--help` 出现在 `--` 之前时一律只输出用法。

## 退出码

| 退出码 | 含义 |
|---|---|
| `0` | 成功 |
| `1` | 运行期失败（例如目标会话不存在、当前没有运行中的 Agent） |
| `2` | 命令行用法错误，此时 stderr 输出错误原因与完整用法 |
