---
title: agents-relay 参考
description: "agents-relay 的命令行选项、协议路径与握手消息、健康检查、密钥规则，以及宿主侧 --relay 选项的校验与报错"
locale: zh
---

# agents-relay 参考

本页列出 `@ai-zen/agents-relay` 的命令行选项、路径与握手消息、健康检查、密钥规则，以及宿主侧 `--relay` / `--relay-id` / `--relay-key` 的校验规则与英文报错原文。部署步骤与使用场景见[使用文档](./guide.md)，宿主一侧的其余选项见 [`agents-host` 参考](../host/reference.md)，宿主内部的 SDK 接口见 [`agents-sdk` 参考](../sdk/reference.md)。

## 当前状态与构建运行

`@ai-zen/agents-relay` 尚未发布到 npm，因此没有可安装的包，也没有 `npx agents-relay`。使用前需在本仓库构建后直接运行：

```console
$ pnpm --filter @ai-zen/agents-relay build
$ node packages/relay/dist/cli.js --port 8787 --key <至少 32 个字符的密钥>
```

`package.json` 中已声明 `bin: { "agents-relay": "dist/cli.js" }` 与子路径导出 `@ai-zen/agents-relay/protocol`；发布后即可改为 `npx agents-relay` 或全局安装使用。

## 命令行选项

```
usage: agents-relay [options]
```

| 选项 | 默认值 | 说明 |
|---|---|---|
| `--port <number>` | `8787` | 监听端口，整数 0 到 65535；`0` 由系统分配空闲端口 |
| `--host <address>` | `127.0.0.1` | 监听地址 |
| `--public` | 无 | 监听所有网口（`0.0.0.0`）；仅明文 WebSocket，不带 TLS；与 `--host` 二选一 |
| `--key <secret>` | 无 | 宿主必须出示的预共享密钥，至少 32 个字符 |
| `--key-file <path>` | 无 | 从该文件读取密钥（读取后去除首尾空白） |
| `--help` | — | 输出完整用法，退出码 0 |

启动成功后向 stderr 输出 `listening on ws://<host>:<port>`；收到 `SIGINT` 或 `SIGTERM` 后关闭并输出 `stopped`，退出码 0。

退出码：`0` 成功；`1` 无法读取密钥文件（`Cannot read --key-file "<path>": <原因>`）与其他运行期失败；`2` 用法错误（随后输出完整用法）。

| 触发条件 | 输出原文 |
|---|---|
| `--port` 非整数、空字符串或越界 | `Cannot read --port: "<value>" is not a port number` |
| `--port` 缺值 | `Cannot read --port: no number follows` |
| `--host` 缺值 / 为空 | `Cannot read --host: no address follows` / `Cannot read --host: the address is empty` |
| 同时给出 `--public` 与 `--host` | `Cannot read command line: --public already picks the listen address, do not give --host as well` |
| `--key` 与 `--key-file` 同时给出 | `Cannot read command line: give either --key or --key-file, not both` |
| 两者都未给出 | `Cannot start the relay without a key: give --key <secret> or --key-file <path>` |
| 密钥短于 32 个字符 | `Cannot use this relay key: it must be at least 32 characters` |
| 未知选项 | `Cannot read command line: unknown option "<flag>"` |

密钥只以 SHA-256 摘要形式参与比较（`timingSafeEqual`）；宿主连接时以 `Authorization: Bearer <key>` 出示。

## 协议与路径

中继是一条**不解析内容的 WebSocket 管道**：它把宿主的一条出站连接与客户端的入站连接逐帧对转，不解读其中的 tRPC 消息。

| 路径 | 用途 | 鉴权 |
|---|---|---|
| `/c`（`CONTROL_PATH`） | 宿主的控制连接：宿主连上后发送 `hello`，随后接收 `attach` 指令 | `Authorization: Bearer <key>`，不符时回应 `401 Unauthorized` |
| `/a`（`ATTACH_PATH`） | 宿主为中转某条客户端连接而拨出的数据连接，连上后发送 `attached` | 同上 |
| `/h/<hostId>`（`CLIENT_PATH_PREFIX` + id） | 客户端入站连接；`hostId` 不合法时 `404 Not Found`，该 id 当前没有已注册宿主时 `503 Service Unavailable` | 无（客户端凭令牌访问宿主，由宿主校验） |
| `/healthz`（`GET`） | 健康检查，返回 `200` 与文本 `ok` | 无 |

其他路径回应 `404 Not Found`。控制消息（JSON 文本帧）：

| 消息 | 方向 | 字段 |
|---|---|---|
| `hello` | 宿主 → 中继 | `hostId`（`^[A-Za-z0-9_-]{1,64}$`）、`hostVersion` |
| `registered` | 中继 → 宿主 | `hostId`、`replaced`（是否替换了同 id 的旧连接） |
| `attach` | 中继 → 宿主 | `attachId`（至少 16 个字符，服务端以 16 字节随机数生成 base64url） |
| `attached` | 宿主 → 中继 | `attachId`（必须与 `attach` 一致） |

连接建立的过程：客户端连接 `/h/<hostId>` → 中继暂挂该连接、生成 `attachId` 并在控制连接上发送 `attach` → 宿主拨出 `/a` 并发送 `attached` → 中继把宿主的数据连接与客户端连接对接，此后双向逐帧转发并透传关闭码（非 1000 到 4999、且不是 1005 / 1006 的关闭码原样转发，其余转为 1000）。同一 `hostId` 已有宿主时，新注册会顶替旧连接：旧连接的控制帧被关闭码 `4001`（`CLOSE_REPLACED`）关闭，其数据连接与客户端连接以 `1001`（`CLOSE_GOING_AWAY`）关闭。

超时与心跳常量（`@ai-zen/agents-relay/protocol` 导出）：`HELLO_TIMEOUT_MS` 5000（控制连接在此时间内未发送 `hello` 即以 `1008` 关闭）、`CONTROL_HEARTBEAT_MS` 5000、`CONTROL_PONG_WAIT_MS` 3000、`ATTACH_TTL_MS` 10000（客户端的挂起连接与宿主的 `attached` 都在此时间内完成）、`RECONNECT_BASE_MS` 250、`RECONNECT_MAX_MS` 5000、`MIN_KEY_LENGTH` 32；关闭码 `CLOSE_POLICY` 1008、`CLOSE_UNKNOWN_ATTACH` 4004（`attached` 找不到对应挂起连接）、`CLOSE_REPLACED` 4001、`CLOSE_GOING_AWAY` 1001。

日志行（stderr）：`host registered hostId=<id> hostVersion=<v> replaced=<bool>`、`host gone hostId=<id> reason=replaced|close|heartbeat`、`client connected hostId=<id>`、`client attached hostId=<id>`、`client attach rejected reason=unknown-attach`、`client attach expired hostId=<id>`。

## 明文传输与部署建议

中继仅提供明文 WebSocket，不终结 TLS。对外应部署在反向代理之后，只对外提供 `wss://` 地址；宿主侧的 `--relay` 也只接受 `wss://`（明文 `ws://` 仅限回环主机）。

## 宿主侧的中继选项

宿主通过 `agents-host serve --relay <url>` 接入中继，相关选项与默认文件：

| 选项 | 默认值 | 说明 |
|---|---|---|
| `--relay <url>` | 无 | 中继基址，去掉末尾斜杠；带查询字符串或片段属于用法错误 |
| `--relay-id <id>` | `<数据根>/v2/run/relay-id` | 注册使用的 id；文件不存在时生成 12 字节随机十六进制值并写入（权限 `0600`） |
| `--relay-key <key>` | `<数据根>/v2/run/relay.key` | 预共享密钥，读取后去除首尾空白 |

校验规则与报错原文（均属用法错误，退出码 2）：

| 触发条件 | 输出原文 |
|---|---|
| 地址不是合法 URL | `Cannot read --relay: "<raw>" is not an address` |
| 带查询字符串或片段 | `Cannot read --relay: give the base address only, without query or fragment` |
| 协议不是 `ws` / `wss` | `Cannot read --relay: "<raw>" is not a ws:// or wss:// address` |
| 非回环主机使用 `ws://` | `Cannot read --relay: plain ws:// is only for a loopback relay (127.0.0.1 / ::1 / localhost), not "<hostname>"; use wss://` |
| id 不符合 `^[A-Za-z0-9_-]{1,64}$` | `Cannot use this relay id: it must be 1-64 characters of A-Z a-z 0-9 _ - (got "<value>")` |
| 密钥短于 32 个字符 | `Cannot use this relay key: it must be at least 32 characters` |
| 同时给出 `--relay-key` 与已有 `run/relay.key` | `Cannot read command line: --relay-key and "<数据根>/v2/run/relay.key" both give a key, keep one` |
| 给了 `--relay` 但没有密钥 | `Cannot start with --relay and no key: give --relay-key <key> or put the key in "<数据根>/v2/run/relay.key" (<原因>)` |
| `--relay-id` 未配 `--relay` | `Cannot read command line: --relay-id needs --relay` |
| `--relay-key` 未配 `--relay` | `Cannot read command line: --relay-key needs --relay` |

密钥文件的读取错误由「给了 `--relay` 但没有密钥」那条原文包装，括号内为 `Cannot read the relay key: "<数据根>/v2/run/relay.key" holds none` 或文件的其他读取错误。`run/relay-id` 中已存在的 id 不合法时抛出的是普通异常 `Cannot use this relay id: it must be 1-64 characters of A-Z a-z 0-9 _ - (got "<value>") in "<数据根>/v2/run/relay-id"`，它不属于用法错误，因此退出码为 1 且不输出用法。「同时给出 `--relay-key` 与已有 `run/relay.key`」的判定只看文件是否存在，与文件内容是否有效无关。

## 断开与重连

宿主侧的重连由 `startRelayLink` 负责（宿主内 `src/relay/RelayLink.ts`）：

- 控制连接断开且原因不是被同 id 顶替、也不是 `401` 时，按指数退避重连：首次 250 ms，之后倍增，上限 5000 ms，并叠加 ±20% 抖动；注册成功后计数清零。
- 控制连接以 `4001` 关闭（另一个宿主注册了同一中继 id）时停止重连，日志 `relay: another host registered the same relay id, stopped dialing`。
- 中继以 `401` 拒绝密钥时停止重连，日志 `relay: the relay at <url> rejected the key (401), stopped dialing`。
- 其他情况下分别记录 `relay: cannot reach <url> (<原因>), retrying` 或 `relay: disconnected from <url> (<原因>), retrying`；注册成功时记录 `relay: registered as <id>`（顶替旧连接时追加 `(replaced the previous connection)`）。
- 心跳双向进行：宿主在收到 `registered` 后每 5 秒发送 ping、pong 超时 3 秒则断开重连；中继一侧同样每 5 秒 ping，超时即断开并记录 `host gone hostId=<id> reason=heartbeat`。
- 每次收到 `attach` 时宿主拨出一条新的 `/a` 数据连接，失败时记录 `relay: attach failed (<原因>)`。

客户端一侧（`@ai-zen/agents-sdk/server-client` 的 `connectHost`）不感知中继：它连接到中继给出的 `wss://…/h/<hostId>` 地址，断线重连由 tRPC 的 `createWSClient` 负责，详见 [`agents-sdk` 参考](../sdk/reference.md)的客户端一节。
