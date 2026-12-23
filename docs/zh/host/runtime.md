# 运行环境

本页说明宿主的选项、数据根目录结构与访问控制。

## `serve` 选项

| 选项 | 说明 |
|---|---|
| `--ai-zen-dir <path>` | 数据根；默认读取 `AI_ZEN_DIR`，仍未设置时使用 `~/.ai-zen` |
| `--port <number>` | 监听端口，整数 `0` 到 `65535`；`0` 表示由系统分配空闲端口；默认 `8790` |
| `--host <address>` | 监听地址；默认 `127.0.0.1` |
| `--public` | 监听所有网口（`0.0.0.0`）；仅提供明文 WebSocket，不带 TLS |
| `--launcher` | 声明本机存在启动器：升级后由启动器重新安装并启动宿主 |
| `--relay <url>` | 连接该中继并将本宿主注册到中继；仅支持 `wss://`（`ws://` 仅限回环地址） |
| `--relay-id <id>` | 在中继上使用的 id；默认读取 `<数据根>/v2/run/relay-id`，不存在时自动生成 |
| `--relay-key <key>` | 与中继预先约定的密钥；默认读取 `<数据根>/v2/run/relay.key` |

宿主的命令行输出（用法与错误提示）为英文。在 `--public` 之后再指定 `--host` 属于用法错误，返回 `Cannot read command line: --public already picks the listen address, do not give --host as well`。`--relay-id` / `--relay-key` 在未指定 `--relay` 时同样属于用法错误，分别返回 `Cannot read command line: --relay-id needs --relay` 与 `Cannot read command line: --relay-key needs --relay`。`--port` 仅接受整数；非整数、空字符串或越界值会返回错误提示 `Cannot read --port: "<value>" is not a port number`。

`stop`、`acp`、`token` 仅接受 `--ai-zen-dir`。

## `send` 选项

```
agents-host send --session <id|name> [--priority high|low] [--source <label>]
                 [--idempotency-key <key>] [--ai-zen-dir <path>] -- <消息正文>
```

| 选项 | 说明 |
|---|---|
| `--session <id\|name>` | 目标会话：会话 id，或唯一的会话名称 |
| `--priority <high\|low>` | 投递优先级；默认 `high` |
| `--source <label>` | 消息来源；未指定时视为用户本人发送 |
| `--idempotency-key <key>` | 同键同文的重复投递不会新增第二条消息 |
| `--` 之后的参数 | 消息正文，以单个空格连接为一条消息 |

`--` 必须出现，且其后内容不能为空。目标会话不存在、名称重复，或当前没有运行中的 Agent 时，命令会将原因写入 stderr 并以退出码 1 结束。

## `token` 子命令

| 用法 | 输出 |
|---|---|
| `token create --note <note>` | `Credential: <uuid>`、`Note: …`（提供 note 时）与明文令牌，并附两行提示：`This token is shown only once; the store keeps only its SHA-256 digest` 与 `Hand it to the device that connects, as the token that device presents`；令牌仅在此次输出中出现 |
| `token list` | 每行 `<id>  <状态>`，状态为 `valid` 或 `revoked (<ISO 时间>)`，有 note 时在同一行末尾显示；一条凭证也没有时输出 `No credentials yet. Create one with "agents-host token create --note <note>"` |
| `token revoke <id>` | `Revoked <id>`；已撤销的令牌会追加一行 `Already revoked at …`；id 不存在时 stderr 输出 `Cannot revoke a credential the store does not have: "<id>"`，并以退出码 1 结束 |

`token create` 无需宿主运行：它直接打开该数据根的 SQLite 数据库写入一条凭证。凭证保存在数据库的 `credentials` 表中，只保存令牌的 SHA-256 摘要；撤销即为该记录写入撤销时间。每次调用宿主都会校验令牌，已撤销的令牌立即失效。

## 启动流程

`serve` 的启动流程如下：

1. 检查 `<数据根>/v2/run/app.lock` 中记录的进程是否存活；
2. 若存活，读取 `run/host.json` 中的 `url` 与 `pid`，打印 `already serving at … : nothing to do`，以退出码 0 结束；
3. 若未运行，以 `node <脚本> app --ai-zen-dir <数据根> --port <端口> …` 启动脱离的后台进程，并将其标准输入输出重定向到 `<数据根>/v2/logs/app.log`；
4. 等待后台进程写出 `host.json` 且进程存活（最长 20 秒；子进程提前退出时会立即报错并指向日志文件）；
5. 打印 `serving at ws://… (pid N, data root …)` 与 `logs: …/app.log`，以退出码 0 结束。

传给后台进程的参数包括 `--port`，以及您显式指定的 `--host`（或由 `--public` 折算的 `0.0.0.0`）、`--launcher` 与中继相关参数（`--relay` / `--relay-id` / `--relay-key`）。`send` 与 `acp` 需要启动 App 时固定使用 `--port 0`。

## 数据根目录

本版本写入的所有内容均位于 `<数据根>/v2/` 下：

| 路径 | 说明 |
|---|---|
| `ai-zen.db` | SQLite 数据库：工作区、会话、消息、素材、通知、凭据、模型目录 |
| `settings.json` | 用户级设置（JSONC） |
| `mcp.json` | 用户级 MCP 服务器配置 |
| `agents/<id>.json` | 助手定义，文件名即 id |
| `skills/`、`tools/` | 用户级技能与用户工具 |
| `plugins/`、`plugins.json` | 用户插件目录与启停状态（由可选插件 `UserPluginsPlugin` 发现并加载） |
| `assets/` | 素材的二进制内容，按内容摘要分文件存放 |
| `memory/memory.md` | 跨会话记忆 |
| `logs/app.log` | 后台 App 的日志 |
| `run/` | 运行文件（见下表） |

`run/` 目录内容：

| 文件 | 内容 |
|---|---|
| `host.json` | 发现文件：`pid` / `url` / `version` / `dataRoot` / `startedAt` |
| `app.lock` | 单实例锁：`pid` / `startedAt` |
| `token` | 本机令牌（仅回环监听时写入），权限 `0600`，单行 |
| `next-version.json` | 升级版本锁定记录（见[升级](upgrade.md)） |
| `relay-id` / `relay.key` | 中继身份与密钥（见[中继](relay.md)） |

`run/host.json` 的示例：

```json
{
  "pid": 41822,
  "url": "ws://127.0.0.1:8790",
  "version": "2.0.0-alpha.16",
  "dataRoot": "/home/you/.ai-zen",
  "startedAt": "2026-12-21T09:00:00.000Z"
}
```

每个数据根同时只能运行一个 App；若 `app.lock` 持有者已不存在，下一个 App 会接管该陈旧锁。App 正常停止时会删除 `host.json`。首次启动会写入出厂的助手定义 `agents/default.json` 与用户级 `mcp.json`（包含 `socket-pty` 与 `chrome-devtools`）。模型目录的出厂清单始终由代码合并提供，数据库中仅保存用户修改或新增的记录。

`<数据根>/v2/logs/app.log` 中的首行日志由 `TrpcPlugin` 在监听成功后写入，包含监听地址、版本、发现文件路径、日志目录与凭证文件路径，其后为运行期告警与失败信息。

## 监听地址与访问控制

- 默认 `--host 127.0.0.1`：仅监听回环地址，客户端只能从本机连接。此时宿主在监听之前会将本机令牌写入 `run/token`（权限 `0600`）；令牌不存在时会新建一条，note 为 `local`。
- 指定其他 `--host` 地址或使用 `--public`：不再写入本机令牌文件。客户端连接时需先执行 `agents-host token create --note <设备名>`，并将明文令牌提供给对应设备。日志中也会给出相应提示。
- 宿主仅提供明文 WebSocket，不提供 TLS。如需跨网络访问，请使用[中继](relay.md)或在宿主前部署反向代理，不建议直接启用 `--public`。
