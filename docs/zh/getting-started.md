# 快速开始

本页说明启动宿主、了解数据根、连接宿主、配置模型并开始第一次对话的流程。完成后，可按需查阅[宿主](host/index.md)、[会话](sessions/index.md)与[能力](capabilities/index.md)。

## 启动宿主

宿主以命令行程序形式发布，无需预先全局安装，可直接通过 `npx` 启动：

```console
$ npx -y @ai-zen/agents-host@alpha serve --port 8790
serving at ws://127.0.0.1:8790 (pid 41822, data root /home/you/.ai-zen)
logs: /home/you/.ai-zen/v2/logs/app.log
```

`serve` 仅完成一件事：**确保该数据根上的 App 正在运行**，随后以退出码 0 结束。实际提供服务的，是它启动的后台进程（内部子命令 `agents-host app`），日志写入上述输出中的 `app.log`。重复执行 `serve` 是安全的：若发现 App 已在运行，将打印 `already serving at ws://… : nothing to do` 并以退出码 0 结束。

停止宿主请使用 `agents-host stop`。其余命令与选项见[宿主](host/index.md)。

## 数据根

数据根按以下顺序确定：

| 来源 | 示例 |
|---|---|
| `--ai-zen-dir <path>` | `agents-host serve --ai-zen-dir /tmp/demo` |
| 环境变量 `AI_ZEN_DIR` | `AI_ZEN_DIR=/tmp/demo agents-host serve` |
| 默认值 | `~/.ai-zen` |

本版本写入的所有内容均位于 `<数据根>/v2/` 下，常用路径如下（完整列表见[宿主运行环境](host/runtime.md)）：

| 路径 | 说明 |
|---|---|
| `ai-zen.db` | SQLite 数据库：工作区、会话、消息、素材、通知、凭据、模型目录 |
| `settings.json` | 用户级设置（JSONC） |
| `agents/<id>.json` | 助手定义，文件名即 id |
| `memory/memory.md` | 跨会话记忆 |
| `logs/app.log` | 后台 App 的日志 |

## 连接宿主

终端客户端位于另一个仓库，安装后指定地址即可连接：

```console
$ npm i -g @ai-zen/cli
$ ai --server ws://127.0.0.1:8790
```

未指定 `--server` 时，客户端会先进入连接界面：选择「本机」将在本机确保宿主运行，选择「远程」则需填写地址与令牌。本机令牌无需手动填写：本机实例启动时会将凭证写入 `<数据根>/v2/run/token`（文件权限 `0600`），客户端自动读取该文件。其他设备如需令牌，请使用 `agents-host token create --note <名称>` 创建，明文仅在创建时输出一次，数据库中仅保存 SHA-256 摘要。

## 配置模型

模型目录是**数据库中的实体**，而非设置文件中的文本。以下出厂端点均已提供，仅缺少密钥：

| 端点 id | 名称 | baseUrl |
|---|---|---|
| `openai` | OpenAI | `https://api.openai.com/v1` |
| `bigmodelcn` | BigModelCN (Zhipu AI) | `https://open.bigmodel.cn/api/paas/v4` |
| `deepseek` | DeepSeek | `https://api.deepseek.com/v1` |
| `opencode-go` | OpenCode Go | `https://opencode.ai/inference/go/v1` |

为需要使用的端点填写 `apiKey` 即可：可通过 `models.endpoints.update` 完成（在终端客户端中对应 `/key`），也可由任何已连接宿主的客户端调用。填写密钥时若尚未设置 `defaultModel`，宿主会将该端点中标记为 `primary` 的模型设为 `defaultModel`。

如需新会话在不指定模型时也能正常运行，请将 `defaultModel` 设置为一个存在的模型（通过 `settings.set`，取值必须是目录中的 id）。会话使用的模型按三级解析：**会话 > 助手定义的 `modelId` > `settings.json` 的 `defaultModel`**；三级均无法解析时返回 `model-missing`，不会静默选择默认模型。模型目录与端点的完整说明见[模型目录](settings/models.md)。

## 首次对话

在交互界面中直接输入即可。也可以不打开界面，通过命令行向会话投递一条消息：

```console
$ npx -y @ai-zen/agents-host@alpha send --session <id或名称> -- "请将这段错误日志归类"
{"sessionId":"...","messageId":"..."}
```

`--session` 支持会话 id，也支持名称（名称唯一时）；`--priority` 默认为 `high`，`--source` 为该消息指定来源标签，`--idempotency-key` 可使同键同文的重复投递只记录一条。若目标会话当前没有运行中的 Agent，命令会被拒绝，并提示先唤醒会话。`send` 会自动启动该数据根上的 App（以 `--port 0` 启动，端口由系统分配）。

## 不通过宿主使用

宿主并非必需。`@ai-zen/agents-sdk` 是一个库，使用 `App` 加若干可选插件即可构成一个可用的运行时：提供相同的域服务，没有后台进程，也不监听端口。示例见 [SDK 嵌入宿主](sdk/index.md)。

## 从源码启动

```bash
pnpm install
pnpm -r --filter '@ai-zen/agents-host...' build
node packages/host/dist/cli.js serve --ai-zen-dir /tmp/ai-zen-demo --port 0
```

`--port 0` 表示由系统分配空闲端口，实际使用的端口记录在 `<数据根>/v2/run/host.json` 的 `url` 字段中。仓库根目录还提供 `pnpm dev`，其执行的就是上述构建与 `serve` 流程。
