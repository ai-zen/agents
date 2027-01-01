---
title: agents-host 命令行参考
description: "agents-host 的子命令与选项、退出码、启动流程、数据根文件与监听访问控制、升级与版本锁定"
locale: zh
---

# agents-host 命令行参考

本页按子命令列出 `agents-host` 的选项、输出、退出码与报错原文，并列出启动流程、数据根文件与升级的判定规则。日常运维步骤见[部署与运维](./guide/index.md)，会话操作见[会话](./guide/sessions.md)，中继一侧的选项见 [`agents-relay` 参考](../relay/reference.md)，宿主内部的 SDK 接口见 [`agents-sdk` 参考](../sdk/reference.md)。

## 命令与参数位置

命令行输出（用法与报错）为英文；日志与错误对象以英文源串写出、随宿主语言翻出，本页引用的是英文原文。`--help` 输出完整的用法说明。

```
usage: agents-host <command> [options]
```

第一个参数为子命令；省略该参数或以 `-` 开头（如 `agents-host --port 8791`）时按 `serve` 处理。`--help` 出现在 `--` 之前时一律只输出用法并返回退出码 0。

| 子命令 | 作用 | 接受的选项 |
|---|---|---|
| `serve` | 确保该数据根上的 App 正在运行，随后退出 | `serve` 选项全表 |
| `stop` | 关闭该数据根上的 App | `--ai-zen-dir` |
| `send` | 向会话投递一条消息 | `send` 选项 |
| `acp` | 在当前 stdio 上提供 ACP | `--ai-zen-dir` |
| `token create\|list\|revoke` | 管理访问令牌 | `--ai-zen-dir`、`--note`（仅 `create`） |
| `version` | 输出宿主版本（一行） | 无（其他参数被忽略） |
| `app` | App 本体，供 `serve` / `send` / `acp` / 启动器在后台拉起，不在用法说明中列出 | 同 `serve` |

## `serve` 选项

| 选项 | 默认值 | 说明 |
|---|---|---|
| `--ai-zen-dir <path>` | `AI_ZEN_DIR`，否则 `~/.ai-zen` | 数据根 |
| `--port <number>` | `8790` | 监听端口，整数 0 到 65535；`0` 由系统分配空闲端口 |
| `--host <address>` | `127.0.0.1` | 监听地址 |
| `--public` | 无 | 监听所有网口（`0.0.0.0`）；仅明文 WebSocket，不带 TLS；与 `--host` 二选一 |
| `--launcher` | 无 | 声明本机存在启动器；升级后由启动器重新安装并启动宿主 |
| `--relay <url>` | 无 | 连接并注册到该中继；仅 `wss://`，明文 `ws://` 仅限回环主机 |
| `--relay-id <id>` | `<数据根>/v2/run/relay-id` | 中继 id；文件不存在时生成并写入 |
| `--relay-key <key>` | `<数据根>/v2/run/relay.key` | 与中继预先约定的密钥，至少 32 个字符 |

成功时退出码为 0，并在 stderr 输出以下两种之一：

```text
serving at ws://127.0.0.1:8790 (pid 41822, data root /home/you/.ai-zen)
logs: /home/you/.ai-zen/v2/logs/app.log
```

```text
already serving at ws://127.0.0.1:8790 (pid 41822, data root: /home/you/.ai-zen): nothing to do
```

用法错误（退出码 2，随后输出完整用法）：

| 触发条件 | 输出原文 |
|---|---|
| `--port` 缺值 | `Cannot read --port: no number follows` |
| `--port` 非整数、空字符串或越界 | `Cannot read --port: "<value>" is not a port number` |
| `--host` 缺值 / 为空 | `Cannot read --host: no address follows` / `Cannot read --host: the address is empty` |
| 同时给出 `--public` 与 `--host` | `Cannot read command line: --public already picks the listen address, do not give --host as well` |
| `--relay` 缺值 / 为空 | `Cannot read --relay: no address follows` / `Cannot read --relay: the address is empty` |
| `--relay-id` / `--relay-key` 未配 `--relay` | `Cannot read command line: --relay-id needs --relay` / `Cannot read command line: --relay-key needs --relay` |
| `--ai-zen-dir` 缺值 | `Cannot read --ai-zen-dir: no path follows` |
| 未知选项 | `Cannot read command line: unknown option "<flag>"` |
| 未知子命令 | `Cannot read command line: unknown command "<command>"` |

`--relay`、`--relay-id`、`--relay-key` 的值校验规则与报错原文见 [`agents-relay` 参考](../relay/reference.md)。

## `send` 选项

```bash
agents-host send --session <id|name> [--priority high|low] [--source <label>] \
                 [--idempotency-key <key>] [--ai-zen-dir <path>] -- <消息正文>
```

| 选项 | 默认值 | 说明 |
|---|---|---|
| `--session <id\|name>` | 必填 | 目标会话：会话 id，或名称恰好唯一匹配的会话 |
| `--priority <high\|low>` | `high` | 投递优先级 |
| `--source <label>` | 无 | 消息来源；未指定时按用户本人消息处理 |
| `--idempotency-key <key>` | 无 | 同键同文的重复投递不新增第二条消息 |
| `--ai-zen-dir <path>` | 同 `serve` | 数据根 |
| `--` 之后的参数 | — | 消息正文，以单个空格连接为一条消息 |

输出与失败：成功时 stdout 输出一行 JSON `{"session_id":"…","message_id":"…"}`，退出码 0；失败时把原因写入 stderr，退出码 1。`--` 缺失或其后为空属于用法错误（退出码 2）：`Cannot read command line: the message body goes after "--"`、`Cannot read command line: nothing follows "--", so there is no message body`；未给出 `--session` 时为 `Cannot run send: --session names the session to deliver to`。运行期失败原文包括：

| 情形 | 输出原文 |
|---|---|
| 无法读取发现文件 | `Cannot read the discovery file <路径>: <原因>` |
| 没有发现文件 | `Cannot reach a host: no discovery file at <路径>` |
| 进程已不存在 | `Cannot reach the host at <url>: process <pid> is not running (<路径>)` |
| 没有本机令牌 | `Cannot present a host token: "<路径>" holds none` |
| 连接失败 | `Cannot connect to the host at <url>: <原因>` |
| 读取会话列表失败 | `Cannot read the sessions of the host at <url>: <原因>` |
| 找不到会话 | `Cannot find the session "<输入>": the host at <url> has no session with that id or name` |
| 名称不唯一 | `Cannot tell which session "<输入>" is meant: <N> sessions share that name (<id 列表>)` |
| 会话没有运行中的 Agent | `Cannot deliver to session "<id>": no agent is running it, wake it first` |
| 输入闸关闭（`input-paused`） | `Cannot deliver to session "<id>": the input gate is closed, it does not take new messages` |

## `acp` 与 `token`

`acp` 需要 App 运行时固定以 `--port 0` 拉起，然后在 stdio 上把 ACP 帧逐行转发给宿主：读取 stdin 的每一行（空行跳过）调用 `acp.frame`，`acp.attach` 订阅到的帧逐行写到 stdout。失败时 stderr 输出以下原文并以退出码 1 结束：`Cannot present an app token: "<路径>" holds none`、`Cannot connect to the app at <url>: <原因>`、`Cannot speak ACP on the app at <url>: <原因>`。

`token` 的子命令：

| 用法 | 输出 |
|---|---|
| `token create --note <note>` | `Credential: <uuid>`、（note 非空时）`Note: <note>`、空行与明文令牌，随后两行提示 `This token is shown only once; the store keeps only its SHA-256 digest` 与 `Hand it to the device that connects, as the token that device presents` |
| `token list` | 每行 `<id>  <状态>`，状态为 `valid` 或 `revoked (<ISO 时间>)`，note 非空时行末追加；无凭证时输出 `No credentials yet. Create one with "agents-host token create --note <note>"` |
| `token revoke <id>` | `Revoked <id>`；已撤销时追加 `Already revoked at <ISO 时间>`；id 不存在时 stderr 输出 `Cannot revoke a credential the store does not have: "<id>"`，退出码 1 |

`token` 直接打开该数据根的 SQLite 数据库写入凭证，不要求宿主正在运行；宿主运行时也可以用 `credentials.create` / `credentials.list` / `credentials.revoke` 路由完成同一件事（见[访问凭据](../sdk/plugins/credentials.md)）；存储只保留令牌的 SHA-256 摘要。用法错误（退出码 2）包括 `Cannot run token: expected one of "create", "list" or "revoke"`、`Cannot run token: the subcommand comes first, and "<flag>" is an option`、`Cannot run token: unknown subcommand "<name>"`、`Cannot read command line: --note is not an option of "token <sub>"`、`Cannot read --note: no text follows`、`Cannot run token revoke: missing the credential id`、`Cannot read command line: unexpected argument "<word>"`。

## 退出码

| 退出码 | 含义 |
|---|---|
| `0` | 成功（含「已在运行，无须重复启动」「没有可停止的 App」） |
| `1` | 运行期失败：目标会话不存在、没有运行中的 Agent、拒绝令牌、无法读取发现文件等；stderr 输出原因，重新抛出的异常输出堆栈 |
| `2` | 命令行用法错误：stderr 输出错误原文与完整用法 |
| `75` | 升级退出：宿主按 `run/next-version.json` 的版本退出，等启动器重新安装并启动（`UPGRADE_EXIT_CODE`） |

## 启动流程

`serve` 与 `app` 的分工：`serve` 保证该数据根上的 App 正在运行，然后退出；`app` 是持有数据库、会话、端口与凭证的后台进程。`serve` / `send` / `acp` 共用 SDK 的 `ensureHost`，文案由它给出：

1. 读取 `<数据根>/v2/run/host.json`，其中 `pid` 存活时以 `already serving at … : nothing to do` 结束，退出码 0；
2. 否则读取 `<数据根>/v2/run/app.lock` 中的 `pid`；该进程存活时（另一个进程正在启动）等待 20 秒内出现发现文件，之后同上；超时报错 `Cannot reach the app held by pid <pid>: no discovery file at "<host.json>" after 20000ms (see the log: <日志路径>)`；
3. 都没有时以 `node <脚本> app --ai-zen-dir <数据根> <参数>` 启动脱离的后台进程（`detached: true`），标准输入输出重定向到 `<数据根>/v2/logs/app.log`；`serve` 转发 `--port`、显式指定的 `--host`（`--public` 折算为 `0.0.0.0`）、`--launcher` 与中继参数，`send` / `acp` 固定使用 `--port 0`；存在版本锁定 `run/next-version.json` 时改按 `npx -y @ai-zen/agents-host@<锁定版本>` 启动；
4. 轮询 `run/host.json`，直到出现且其中的 `pid` 存活，最长等待 20 秒；子进程提前退出时报错 `Cannot start the host: the host under the data root "<数据根>" exited (exit code <code>) before writing "<host.json>"; its output is in "<日志路径>"`，超时报错 `Cannot start the host: the host under the data root "<数据根>" did not write "<host.json>" within 20000ms; its output is in "<日志路径>"`；
5. `serve` 向 stderr 输出 `serving at <url> (pid <pid>, data root <数据根>)` 与 `logs: <日志路径>`，退出码 0。

`stop` 不拉起 App：就绪判定与上面相同（发现文件存活，或 `app.lock` 持有者正在启动）；没有就绪的 App 时输出 `no app is running on this data root (<数据根>): nothing to stop`，退出码 0；`run/token` 为空时输出 `Cannot present an app token: "<路径>" holds none`，退出码 1；否则用本机令牌连接并调用 `host.shutdown`，输出 `stopped the app at <url> (pid <pid>)`。

## 数据根布局

本版本写入的全部内容位于 `<数据根>/v2/` 下（`App` 侧字段见 [`agents-sdk` 参考](../sdk/reference.md) 的 `Paths` 表）：

| 路径 | 内容 |
|---|---|
| `ai-zen.db` | SQLite 数据库：工作区、会话、消息、素材、通知、凭证 |
| `models.json` | 模型目录（端点、文本模型、图片模型；JSONC，权限 `0600`） |
| `settings.json` | 用户级设置（JSONC） |
| `mcp.json` | 用户级 MCP 服务器配置 |
| `agents/<id>.json` | 助手定义，文件名即 id |
| `plugins/`、`plugins.json` | 用户插件目录与启停状态 |
| `assets/` | 素材二进制内容，按内容摘要存放 |
| `memory/memory.md` | 跨会话记忆 |
| `logs/app.log` | 后台 App 的日志（由 `serve` / `send` / `acp` 或客户端 `ensureHost` 拉起时写入） |
| `run/` | 运行文件，见下表 |

| `run/` 文件 | 内容 |
|---|---|
| `host.json` | 发现文件：`pid`、`url`、`version`、`dataRoot`、`started_at`；App 正常停止时删除 |
| `app.lock` | 单实例锁：`pid`、`started_at`；持有者已不存在时被下一个 App 接管 |
| `token` | 本机令牌，权限 `0600`，单行；仅回环监听时写入 |
| `next-version.json` | 升级版本锁定：`version`、`requestedAt` |
| `relay-id`、`relay.key` | 中继 id 与密钥，权限 `0600` |

`run/host.json` 示例：

```json
{
  "pid": 41822,
  "url": "ws://127.0.0.1:8790",
  "version": "2.0.0-alpha.31",
  "dataRoot": "/home/you/.ai-zen",
  "started_at": "2026-12-21T09:00:00.000Z"
}
```

## 监听地址与访问控制

| 监听 | 本机令牌 | 客户端令牌 |
|---|---|---|
| `--host 127.0.0.1`（默认） | 监听前写入 `run/token`（`ensureLocalToken`，note 为 `local`，权限 `0600`） | 经 `run/token` 由本机命令（`stop`、`send`、`acp`）自动携带 |
| 其他 `--host` 或 `--public` | 不写入 | 需先执行 `agents-host token create --note <说明>`，把明文令牌交给连接的设备 |

令牌优先级：本机令牌先落盘再绑定端口，写不进去时立即失败，不会先占用端口。每条 `hostProcedure` 都校验握手参数中的 `token`，缺少、不属于本机或已撤销时返回 `unauthorized`（文案 `invalid host access token`）。宿主仅提供明文 WebSocket，不提供 TLS；跨网络访问请使用[中继](../relay/reference.md)或在宿主机前部署反向代理，直接启用 `--public` 属不推荐的部署方式。

## 升级与版本锁定

`upgrades.upgrade`（由 `UpgradesPlugin` 提供，入参 `{ version }`）按以下规则处理：

1. `version` 必须匹配 `^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$`，否则返回 `HostError("version-invalid")`，文案 `"<version>" is not a valid concrete version: the client chooses versions, and the host accepts explicit version numbers only`；
2. 与已安装版本相同视为可用，否则以 `GET https://registry.npmjs.org/@ai-zen/agents-host/<version>` 校验，非 2xx 或请求失败时返回 `HostError("version-not-available")`，文案 `Cannot upgrade to "<version>": the registry has no such version, and neither does the disk`（registry 访问失败另写一条告警 `Cannot reach the registry for "<url>": <原因>`）；
3. 可用时写入 `run/next-version.json`（`{ version, requestedAt }`），返回 `{ version, restarting: true }`，随后通过生命周期端口以退出码 `75` 退出。

版本锁定的生命周期：`UpgradesPlugin` 在 `install` 中读取锁定文件，若锁定版本与已安装版本相同则删除；正常停止（`uninstall`）时若并非正在升级也会删除锁定记录。下次启动时若锁定版本仍与已安装版本不同，启动器或 `ensureHost` 会按 `npx -y @ai-zen/agents-host@<锁定版本>` 拉起该版本。

`--launcher` 的作用是向客户端声明本机存在启动器：携带该选项启动时 `host.initialize` 的应答中 `launcher` 为 `true`，客户端据此判断升级退出后由启动器重新安装并启动宿主；未携带时宿主的退出码 75 需由外部流程处理。`ensureHost` 自身也会在子进程以 75 退出时重新启动一次。

生命周期端口：`host.shutdown` 与升级退出都依赖启动时传入的 `requestShutdown` / `requestExit`。自行嵌入 SDK 且未接入时，`host.shutdown` 返回 `HostError("lifecycle-missing")`（`This host does not support "host.shutdown": it was started without a lifecycle port, so the process cannot be stopped or upgraded`）；该错误码只涉及 `host.shutdown`，其余错误码不因缺少生命周期端口而变化。
