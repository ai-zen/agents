---
title: agents-relay 使用文档
description: "何时需要中继、部署 agents-relay、宿主带 --relay 接入、客户端如何连接以及 TLS 与反向代理提醒"
locale: zh
---

# agents-relay 使用文档

本页说明何时需要中继、如何运行中继、怎样让宿主接入中继，以及客户端如何连接。中继的命令行选项、协议路径、握手消息与报错原文见 [agents-relay 参考](./reference.md)；宿主一侧的选项与退出码见 [agents-host 参考](../host/reference.md)。

## 何时需要中继

宿主默认只监听回环地址，本机客户端可直接连接。以下情形需要中继：

- 宿主位于 NAT 或防火墙之后，远端客户端无法直连宿主，而宿主所在机器可以主动出网。
- 不希望把宿主端口暴露到公网，也不希望在宿主机上部署反向代理。

中继是一条**不解析内容的 WebSocket 管道**：宿主主动向中继建立一条出站连接，远端客户端连接中继后即可访问宿主。中继不解读其中的消息，也不校验访问令牌——令牌仍由宿主校验。若只是本机或同一内网使用，直接让客户端连接宿主的地址即可，无需中继。

## 部署中继

`@ai-zen/agents-relay` 尚未发布到 npm，因此没有可安装的包，也没有 `npx agents-relay`。使用前需在本仓库构建后再运行：

```console
$ pnpm --filter @ai-zen/agents-relay build
$ node packages/relay/dist/cli.js --port 8787 --key <至少 32 个字符的密钥>
```

| 选项 | 说明 |
|---|---|
| `--port <number>` | 监听端口，`0` 表示由系统分配；默认 `8787` |
| `--host <address>` | 监听地址；默认 `127.0.0.1` |
| `--public` | 监听所有网口；与 `--host` 二选一 |
| `--key <secret>` | 宿主必须出示的预共享密钥，至少 32 个字符 |
| `--key-file <path>` | 从文件读取密钥 |

密钥建议从文件读取，避免留在 shell 历史中：

```bash
printf '%s' "$(openssl rand -hex 24)" > /etc/ai-zen/relay.key
chmod 600 /etc/ai-zen/relay.key
node packages/relay/dist/cli.js --port 8787 --key-file /etc/ai-zen/relay.key
```

健康检查为 `GET /healthz`，返回 `200` 与文本 `ok`。中继收到 `SIGINT` 或 `SIGTERM` 后关闭并输出 `stopped`。

## 宿主接入中继

在启动宿主时指定中继地址，密钥以 `--relay-key` 给出，或写入 `<数据根>/v2/run/relay.key`（权限 `0600`）：

```bash
mkdir -p ~/.ai-zen/v2/run
printf '%s' "<与中继相同的密钥>" > ~/.ai-zen/v2/run/relay.key
chmod 600 ~/.ai-zen/v2/run/relay.key
agents-host serve --relay wss://relay.example.com
```

- 中继 id 默认读取 `<数据根>/v2/run/relay-id`；文件不存在时生成 12 字节的随机十六进制值并写入（权限 `0600`），也可用 `--relay-id <id>` 指定，取值限于 1 到 64 个字符的 `A-Z a-z 0-9 _ -`。
- `--relay` 只接受基址，带查询字符串或片段属于用法错误；只接受 `wss://`，明文 `ws://` 仅限回环主机。
- 命令选项与文件同时提供密钥时属于用法错误：`--relay-key` 与已有 `run/relay.key` 只能保留一个。
- 宿主注册成功后自动保持连接；连接断开时按指数退避重连，注册成功即清零计数。
- 同一中继 id 只能由一个宿主占用：后注册的宿主会顶替旧连接，被顶替的宿主停止重连并写一行日志。

## 客户端连接

远端客户端连接中继给出的地址，形如 `wss://relay.example.com/h/<中继 id>`：

```bash
ai --server wss://relay.example.com/h/<中继 id>
```

连接后仍需提供该宿主的访问令牌。令牌与客户端界面中的地址填写方式见 [agents-host 部署与运维](../host/guide/index.md)；使用 SDK 连接时把地址交给 `connectHost(url, { token })`。客户端一侧不感知中继：断线重连由客户端自身负责。

## TLS 与反向代理

中继仅提供明文 WebSocket，不终结 TLS；直接把它暴露到公网时，连接内容与密钥都以明文传输。推荐的部署方式是把中继放在支持 TLS 的反向代理之后，只对外提供 `wss://` 地址，例如让代理把 `https://relay.example.com` 的 WebSocket 升级请求转发到 `http://127.0.0.1:8787`；转发时保留路径前缀，客户端使用的 `wss://relay.example.com/h/<中继 id>` 才能被中继识别。宿主侧同样只使用 `wss://` 地址接入。健康检查 `GET /healthz` 也可由代理转发给外部探测。

## 排查

| 现象 | 处理方式 |
|---|---|
| 日志出现 `relay: the relay at <url> rejected the key (401), stopped dialing` | 宿主出示的密钥不被中继接受，确认两边密钥一致且都不少于 32 个字符 |
| 日志出现 `relay: another host registered the same relay id, stopped dialing` | 两个宿主用了同一个 `relay-id`，请为其中之一删除或更换 `run/relay-id` |
| 客户端连不上中继地址 | 确认地址中的路径为 `/h/<中继 id>`，且该 id 对应的宿主已在线 |
| 宿主无法连接中继 | 检查宿主到中继的出网通路，以及 `--relay` 是否使用了 `wss://` |

重连、心跳与日志行的具体文案见 [agents-relay 参考](./reference.md)。
