---
title: 部署与运维
description: "agents-host 的日常运维步骤：启动与停止、数据根、监听地址与访问令牌、升级、接入中继"
locale: zh
---

# agents-host 部署与运维

本页给出 `agents-host` 的日常操作步骤：启动与停止、数据根的确定方式与常用路径、监听地址与访问令牌、升级、接入中继。子命令的选项全表、输出原文与退出码见 [agents-host 参考](../reference.md)；会话的创建与使用见[会话](./sessions.md)。

## 启动与停止

```console
$ npx -y @ai-zen/agents-host@alpha serve --port 8790
serving at ws://127.0.0.1:8790 (pid 41822, data root /home/you/.ai-zen)
logs: /home/you/.ai-zen/v2/logs/app.log
```

`serve` 只做一件事：确保该数据根上的后台 App 正在运行，随后以退出码 0 结束。实际提供服务的是它启动的进程（内部子命令 `agents-host app`），标准输出重定向到 `logs/app.log`。重复执行是安全的，App 已在运行时输出 `already serving at ws://127.0.0.1:8790 (pid 41822, data root: /home/you/.ai-zen): nothing to do`。

| 操作 | 命令 | 结果 |
|---|---|---|
| 启动宿主 | `agents-host serve --port 8790` | 已在运行时提示并正常结束 |
| 查看状态 | `agents-host serve` 的输出，或阅读 `<数据根>/v2/run/host.json` | 该文件给出 `pid`、`url`、`version`、`dataRoot`、`started_at` |
| 查看日志 | 打开 `<数据根>/v2/logs/app.log` | 开头几行含监听地址、版本、发现文件、日志目录与令牌文件路径 |
| 停止宿主 | `agents-host stop` | 通过本机令牌调用 `host.shutdown`；没有运行中的 App 时提示 `no app is running on this data root (<数据根>): nothing to stop` |
| 查看版本 | `agents-host version` | 输出一行版本号 |

第一个参数为子命令，省略或以 `-` 开头时按 `serve` 处理（`agents-host --port 8791` 等价于 `serve --port 8791`）；`--help` 输出完整用法。退出码 `0` 表示成功，`1` 表示运行期失败（原因写入 stderr），`2` 表示用法错误，`75` 表示升级退出。

## 数据根

数据根依次取 `--ai-zen-dir <path>`、环境变量 `AI_ZEN_DIR`、`~/.ai-zen`。同一数据根同时只能运行一个 App，锁文件为 `<数据根>/v2/run/app.lock`。

本版本写入的内容全部位于 `<数据根>/v2/` 下，常用路径：

| 路径 | 内容 |
|---|---|
| `ai-zen.db` | SQLite 数据库：工作区、会话、消息、素材、通知、凭据 |
| `models.json` | 模型目录（端点、文本模型、图片模型；JSONC，权限 `0600`） |
| `settings.json` | 用户级设置（JSONC） |
| `mcp.json` | 用户级 MCP 服务器配置 |
| `agents/<id>.json` | 助手定义，文件名即 id |
| `skills/`、`tools/` | 用户级技能与用户工具 |
| `plugins/`、`plugins.json` | 用户插件目录与启停状态 |
| `memory/memory.md` | 跨会话记忆 |
| `logs/app.log` | 后台 App 的日志 |
| `run/` | 运行文件：`host.json`、`app.lock`、`token`、`next-version.json`、`relay-id`、`relay.key` |

完整列表与各文件的字段见 [agents-host 参考](../reference.md)。

## 监听地址与访问令牌

默认监听 `127.0.0.1:8790`，仅本机可连接。此时宿主在监听之前把本机令牌写入 `<数据根>/v2/run/token`（权限 `0600`），`stop`、`send`、`acp` 与本机客户端自动读取该文件，无需手动填写。令牌不存在或已失效时会新建一条 note 为 `local` 的凭证。

指定其他 `--host` 地址或使用 `--public` 时不再写入本机令牌文件，需为每台设备另行创建令牌：

```console
$ agents-host token create --note laptop
Credential: <uuid>
Note: laptop

<明文令牌>

This token is shown only once; the store keeps only its SHA-256 digest
Hand it to the device that connects, as the token that device presents
```

明文只在此次输出中出现，数据库只保存 SHA-256 摘要；把该令牌填入客户端或 `connectHost` 的 `token` 即可。`token list` 列出凭证及其状态（`valid` 或 `revoked (<时间>)`），`token revoke <id>` 撤销并立即生效。`token` 子命令直接打开数据库，不要求宿主正在运行。

宿主只提供明文 WebSocket，不提供 TLS。跨网络访问请使用中继，或在宿主前部署反向代理；直接启用 `--public` 属于不推荐的部署方式。

## 升级

升级由客户端发起、宿主执行。在终端客户端中执行 `/upgrade`：客户端选定具体版本后调用 `upgrades.upgrade`，宿主校验该版本（与已安装版本相同视为可用，否则访问 npm registry 确认），可用时写入 `<数据根>/v2/run/next-version.json` 并以退出码 `75` 退出，等待重新安装与启动。会话与历史保存在数据库中，重启后仍在，但正在进行的请求会被中断。宿主只接受完整的三段式版本号，不接受「最新版」这类选择。

`--launcher` 用于声明本机存在启动器：

```bash
agents-host serve --launcher
```

携带该选项时 `host.initialize` 的应答中 `launcher` 为 `true`，客户端据此判断升级退出后由启动器重新安装并启动宿主；未携带时，退出码 `75` 之后的重启由外部流程负责。升级的判定规则与报错原文见 [agents-host 参考](../reference.md)。

## 接入中继

宿主位于 NAT 或防火墙之后、客户端无法直接访问时，让宿主主动向中继建立出站连接，步骤如下。

1. 在可被客户端访问的机器上运行中继，密钥至少 32 个字符。`@ai-zen/agents-relay` 尚未发布到 npm，需先在本仓库构建再运行：
   ```bash
   pnpm --filter @ai-zen/agents-relay build
   node packages/relay/dist/cli.js --port 8787 --key <密钥>
   ```
2. 带 `--relay` 启动宿主。密钥可用 `--relay-key` 直接给出，或写入 `<数据根>/v2/run/relay.key`；中继 id 默认读取 `run/relay-id`，文件不存在时自动生成：
   ```bash
   mkdir -p ~/.ai-zen/v2/run
   printf '%s' "<密钥>" > ~/.ai-zen/v2/run/relay.key
   chmod 600 ~/.ai-zen/v2/run/relay.key
   agents-host serve --relay wss://relay.example.com
   ```
3. 客户端连接中继给出的地址（形如 `wss://relay.example.com/h/<中继 id>`），令牌仍由宿主校验；宿主断开后会自动重连。

`--relay` 只接受 `wss://`（明文 `ws://` 仅限回环主机），且只接受基址，带查询字符串或片段属于用法错误。中继本身不终结 TLS，对外应部署在反向代理之后。中继的选项、协议与报错原文见 [agents-relay 参考](../../relay/reference.md)，部署细节见 [agents-relay 使用文档](../../relay/guide.md)。

## 下一步

| 您想做的事 | 请阅读 |
|---|---|
| 创建会话、投递消息、管理上下文与交接 | [会话](./sessions.md) |
| 添加工具、技能、MCP 并限制权限 | [能力概览与权限](./capabilities.md) |
| 修改设置、助手定义与模型目录 | [设置、助手定义与模型目录](./settings.md) |
| 在编辑器中接入 | [编辑器接入（ACP）](./acp.md) |
| 在自有程序中装配同一套宿主 | [agents-sdk 使用文档](../../sdk/guide.md) |
