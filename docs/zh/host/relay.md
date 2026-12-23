# 中继

当宿主位于 NAT 或防火墙之后、客户端无法直接访问时，可以通过中继接入：宿主主动向中继建立一条出站连接，远端客户端连接中继后即可访问宿主。

## 运行中继

中继是另一个可执行文件 `agents-relay`（包 `@ai-zen/agents-relay`）：一条不解析内容的 WebSocket 管道，将宿主的一条出站连接与其客户端连接起来。

该包尚未发布到 npm，因此暂时无法直接安装，也没有 `npx agents-relay`。如需使用，请先在本仓库构建再执行：

```console
$ pnpm --filter @ai-zen/agents-relay build
$ node packages/relay/dist/cli.js --port 8787 --key <至少 32 个字符的密钥>
```

正式发布后，即可通过包安装或 `npx agents-relay` 使用。

| 选项 | 说明 |
|---|---|
| `--port <number>` | 监听端口；`0` 表示由系统分配；默认 `8787` |
| `--host <address>` | 监听地址；默认 `127.0.0.1` |
| `--public` | 监听所有网口；与 `--host` 二选一 |
| `--key <secret>` | 宿主必须出示的预共享密钥，至少 32 个字符 |
| `--key-file <path>` | 从文件读取密钥 |

中继同样仅提供明文 WebSocket，不终结 TLS：请将其部署在反向代理之后，对外提供 `wss://`。健康检查接口为 `GET /healthz`，返回 200。

## 将宿主接入中继

在启动宿主时指定中继地址：

```bash
agents-host serve --relay wss://relay.example.com
```

注意事项：

- `--relay` 仅接受基址，带查询字符串或片段属于用法错误（`Cannot read --relay: give the base address only, without query or fragment`）；明文 `ws://` 仅接受回环主机（`127.0.0.1`、`::1`、`localhost`）。
- 未指定 `--relay-id` 时读取 `<数据根>/v2/run/relay-id`；文件不存在时生成 12 字节的随机十六进制值并写入（权限 `0600`）。id 只能由 1 到 64 个字符的 `A-Za-z0-9_-` 组成。
- 未指定密钥时读取 `<数据根>/v2/run/relay.key`；命令选项与文件同时提供密钥时返回错误提示 `Cannot read command line: --relay-key and "<文件路径>" both give a key, keep one`；两者都没有时返回错误提示 `Cannot start with --relay and no key: give --relay-key <key> or put the key in "<数据根>/v2/run/relay.key"`。密钥长度至少 32 个字符。
- 宿主注册成功后，远端客户端使用中继提供的 `wss://…` 地址接入；连接断开后宿主会自动重连。
