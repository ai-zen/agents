# 宿主

`agents-host` 是这一仓交出的命令。它有两个角色：`serve` 只负责把宿主叫起来（确保这份数据根上的 App 在跑，然后退出），`app` 是真正干活的那个后台进程（库、会话、端口、凭证都在它手里）。别的子命令 (`stop` / `send` / `acp` / `token`) 都是这两者之上的小工具。

## 命令一览

```
usage: agents-host <command> [options]
```

| 子命令 | 做什么 |
|---|---|
| `serve` | 确保这份数据根上的 App 在跑；已经在跑就说一声并退 0 |
| `stop` | 关掉这份数据根上的 App（先找 `app.lock` 与 `host.json`，再用本机令牌调 `host.shutdown`） |
| `send` | 往一个会话投一句话，然后把 `{ sessionId, messageId }` 印成一行 JSON |
| `acp` | 在这一根 stdio 上讲 ACP（见 [ACP](acp.md)） |
| `token create\|list\|revoke` | 造 / 列 / 撤访问令牌 |
| `version` | 印宿主版本 |
| `app` | App 本体（内部子命令，由 `serve` / `send` / `acp` 拉起，不写在用法里） |
| `--help` | 印用法并退 0 |

第一个词就是子命令；省略，或者以 `-` 开头，就按 `serve` 处理（`agents-host --port 8791` 等于 `serve --port 8791`）。`--help` 出现在 `--` 之前一律只印用法。

退出码：`0` 成功；`1` 跑起来之后失败；`2` 命令行本身用错（此时 stderr 上是那句原因加整份用法）。

## `serve` 的选项

| 选项 | 含义 |
|---|---|
| `--ai-zen-dir <path>` | 数据根；缺省读 `AI_ZEN_DIR`，再缺省 `~/.ai-zen` |
| `--port <number>` | 监听端口，整数 `0` 到 `65535`；`0` 让系统挑一个空端口；缺省 `8790` |
| `--host <address>` | 监听地址；缺省 `127.0.0.1` |
| `--public` | 听所有网口（`0.0.0.0`）；只有明文 WebSocket，不带 TLS |
| `--launcher` | 这台机器上有个启动器：升级之后由它重装并重启宿主 |
| `--relay <url>` | 拨这个中继并把这一台注册上去；`wss://`（`ws://` 只给回环） |
| `--relay-id <id>` | 在这台中继上用的 id；缺省取 `<数据根>/v2/run/relay-id`，没有就铸一个 |
| `--relay-key <key>` | 与中继预先约定的密钥；缺省读 `<数据根>/v2/run/relay.key` |

`--public` 与 `--host` 写在一起是用法错误（两样都在选监听地址）。`--relay-id` / `--relay-key` 离开 `--relay` 也是用法错误。`--port` 只收整数，非整数、空串、越界都报"不是端口号"。

`stop`、`acp`、`token` 只认 `--ai-zen-dir`。

## `send` 的选项

```
agents-host send --session <id|name> [--priority high|low] [--source <label>]
                 [--idempotency-key <key>] [--ai-zen-dir <path>] -- <消息正文>
```

| 选项 | 含义 |
|---|---|
| `--session <id\|name>` | 投给谁：会话 id，或者一个唯一的名字 |
| `--priority <high\|low>` | 投递档位；缺省 `high` |
| `--source <label>` | 这句话从哪来；不给就按用户本人算 |
| `--idempotency-key <key>` | 同键同文的重复投递不新增第二条 |
| `--` 之后的词 | 正文，用单个空格连成一条消息 |

`--` 必须出现，后面不能是空的。目标会话不存在、名字撞车、或者眼下没有活着的 agent 时，它把原因写到 stderr 并退 1。

## `token` 子命令

| 用法 | 输出 |
|---|---|
| `token create --note <note>` | `Credential: <uuid>`、`Note: …`、明文令牌两行提示；令牌只在这一次输出里出现 |
| `token list` | 每行 `<id>  valid` 或 `<id>  revoked (<ISO 时间>)`，有 note 时后面跟 note |
| `token revoke <id>` | `Revoked <id>`；已经撤过的再加一行 `Already revoked at …`；没有这个 id 退 1 |

`token create` 不需要宿主在跑：它直接打开这份数据根的 SQLite 库写一条凭证。凭证存在库里的 `credentials` 表，只留令牌的 SHA-256，撤销就是给那一行记上撤销时间；每次调用宿主都要过令牌闸，被撤的那条当即失效。

## 后台 App 与发现文件

`serve` 的行为是这样：

1. 先看 `<数据根>/v2/run/app.lock` 里的 pid 是不是还活着；
2. 活着就读 `run/host.json` 里的 `url` 与 `pid`，打印 `already serving at … : nothing to do`，退 0；
3. 不在跑就用 `node <本脚本> app --ai-zen-dir <数据根> --port <端口> …` 起一个脱离的后台进程，标准输入输出重定向到 `<数据根>/v2/logs/app.log`；
4. 等后台把 `host.json` 写出来并且那个 pid 活着（等 20 秒；子进程提前退出会立刻报错并指向日志）；
5. 打印 `serving at ws://… (pid N, data root …)` 与 `logs: …/app.log`，退 0。

传给后台的旗标除了 `--port`，还有你显式给过的 `--host`（或 `--public` 折算成的 `0.0.0.0`）、`--launcher` 与中继那三条。`send` 与 `acp` 需要把 App 叫起来时固定用 `--port 0`。

`run/host.json` 是发现文件，五个字段：

```json
{
  "pid": 41822,
  "url": "ws://127.0.0.1:8790",
  "version": "2.0.0-alpha.15",
  "dataRoot": "/home/you/.ai-zen",
  "startedAt": "2026-12-21T09:00:00.000Z"
}
```

`run/app.lock` 也是一份小 JSON（`pid` 与 `startedAt`），App 起来时用"先写临时文件再硬链接到那个名字"的方式抢，抢不到且持有者还活着就当场拒开并点名那个 pid；持有者已经不在的陈旧锁由下一个 App 接管。App 正常停时会删掉 `host.json`。

一行日志的样子（`<数据根>/v2/logs/app.log`，由 `TrpcPlugin` 在监听之后写出）：监听地址、版本、发现文件路径、日志目录、凭证文件路径，后面是运行期告警与失败。

## 监听地址与对外

- 缺省 `--host 127.0.0.1`：只回环，客户端只能从本机连；这时宿主在监听之前会把本机令牌写进 `run/token`（`0600`），没有令牌就现铸一条、note 写 `local`。
- `--host <别的地址>` 或 `--public`：不再写本机令牌文件。这时要连它得先 `agents-host token create --note <设备名>`，把明文令牌交给那台设备。日志里那一行也会提醒这件事。
- 宿主只说明文 WebSocket，不做 TLS。要跨网就别直接开 `--public`，走中继或自己前面挂一层反向代理。

## 中继

中继是另一个可执行文件 `agents-relay`（包 `@ai-zen/agents-relay`）：一条不解析内容的 WebSocket 管道，把宿主的一条出站连接和它的客户端接在一起。

这个包目前还没有发布到 npm，所以装不到、也没有 `npx agents-relay`。现在要跑就从本仓构建后执行：

```console
$ pnpm --filter @ai-zen/agents-relay build
$ node packages/relay/dist/cli.js --port 8787 --key <至少 32 个字符的密钥>
```

发版之后包与上面那个 `npx agents-relay` 的写法就都成立。

| 选项 | 含义 |
|---|---|
| `--port <number>` | 监听端口；`0` 让系统挑；缺省 `8787` |
| `--host <address>` | 监听地址；缺省 `127.0.0.1` |
| `--public` | 听所有网口；与 `--host` 二选一 |
| `--key <secret>` | 宿主必须出示的预共享密钥，至少 32 个字符 |
| `--key-file <path>` | 从文件读密钥 |

中继同样只说明文 WebSocket、不终结 TLS：把它放在反向代理后面，对外发 `wss://`。健康检查是 `GET /healthz` → 200。

宿主一侧用 `--relay wss://relay.example.com` 拨过去。细节：

- `--relay` 只收基址，带查询串或片段是用法错误；明文 `ws://` 只接受回环主机（`127.0.0.1`、`::1`、`localhost`）。
- `--relay-id` 不给时读 `<数据根>/v2/run/relay-id`，文件不在就用 12 字节随机十六进制铸一个写进去（权限 `0600`）。id 只能是 1 到 64 个字符的 `A-Za-z0-9_-`。
- 密钥不给时读 `<数据根>/v2/run/relay.key`；两边都有（命令选项 + 文件）会报"两个来源都给了密钥，留一个"；两边都没有就报"缺密钥"。密钥至少 32 个字符。
- 宿主注册之后，远端客户端拿中继给出的 `wss://…` 地址连进来；断开后宿主自己重拨。

## 升级与版本 pin

升级是客户端发起的一件事，宿主只执行：

1. 调用 `host.upgrade`，参数 `{ version }`。版本号必须是明确的三段式（可带预发布/构建后缀），宿主不接受"最新版"这类选择 —— 版本选择由客户端负责。
2. 宿主检查这个版本是否可用：等于当前装着的版本直接算可用，否则去 `https://registry.npmjs.org/@ai-zen/agents-host/<version>` 看一眼。
3. 可用就写 `<数据根>/v2/run/next-version.json`（`{ version, requestedAt }`），回 `{ version, restarting: true }`，然后以退出码 `75` 退出。
4. 下一次启动：若 pin 里的版本正好等于已经装着的版本，pin 被清掉；正常停机时若当时并没有在升级，pin 也清掉。

`--launcher` 告诉宿主"这台机器上有个启动器"。带着它起来时，`host.initialize` 的应答里 `launcher` 为 `true`，客户端据此知道升级之后会有人把进程重新装好再拉起来；不带这个选项，退出码 75 之后由谁拉起进程是外面的事。

`host.shutdown` 与升级的退出都走同一份生命周期端口；若 App 启动时没有接这个端口（自己嵌 SDK 的场合），这两条会回 `lifecycle-missing`。

## 数据根里的 `run/` 目录

| 文件 | 是什么 |
|---|---|
| `host.json` | 发现文件：`pid` / `url` / `version` / `dataRoot` / `startedAt` |
| `app.lock` | 单实例锁：`pid` / `startedAt` |
| `token` | 本机令牌（仅回环监听时写），`0600`，一行 |
| `next-version.json` | 升级 pin |
| `relay-id` / `relay.key` | 中继身份与密钥 |

其它目录（库、设置、助手定义、技能、工具、插件、素材、记忆、日志）见[快速开始](getting-started.md)与[设置](settings.md)。
