# 设置

这里有两类东西，别混在一起看：

- **设置**是几格标量，写在两份 JSONC 文件里（用户级与项目级）；
- **模型目录**（端点、文本模型、图片模型）是库里的实体，有 id、有增改删，出厂那几条由代码给出。

助手定义（`agents/<id>.json`）与 MCP 配置（`mcp.json`）各在自己的文件里，也记在本页末尾与[能力](capabilities.md)。

## 两层 JSONC

| 层 | 文件 | 在 `settings.get` 里的 `layer` |
|---|---|---|
| 项目级 | `<项目>/.ai-zen/settings.json` | `workspace` |
| 用户级 | `<数据根>/v2/settings.json` | `user` |
| 出厂默认 | 代码里的 `default` | `default` |

读的时候按 **项目 > 用户 > 出厂** 取值：项目层写了这一格就用它，否则用用户层，否则出厂值。两份都是 JSONC —— 可以写注释，写错了（读不出来、不是对象、语法错在某行某列）那份层贡献零格，并各自报一次原因；报错的状态下写这一层会被拒（`config-unreadable`），不会盲目覆盖文件。文件里不认识的键会告警点名，读的时候忽略。

## 每一格

内核与插件一共登记这些键（`settings.get` 会把 `key` / `type` / `values` 或 `choices` / `range` / `default` / `label` / `value` / `layer` 一并列出来；`label` 在宿主侧按当前语言翻好，客户端拿到的就是该语言的文案）：

| 键 | 类型 | 取值 / 引用 | 出厂 | 管什么 |
|---|---|---|---|---|
| `language` | string | `en`、`zh` | `en` | 宿主输出内容（通知、报错、提示）用的语言 |
| `autoTitle` | boolean | — | `true` | 新会话首次回复后是否自动生成会话名称 |
| `maxToolOutput` | number | `min: 1` | `32768` | 单次工具调用输出提供给模型的最大字符数 |
| `abortedMessageStrategy` | string | `keep`、`drop` | `keep` | 请求中断时是否保留模型已输出的内容 |
| `abortedToolRoundStrategy` | string | `fill`、`drop` | `fill` | 中断时工具调用组的处理方式 |
| `defaultAgent` | string | 引用 `agents` | `default` | 未指定助手时用的助手定义 |
| `defaultModel` | string | 引用 `models`，可为空 | `null` | 会话与助手定义都没指定模型时用的模型 |
| `defaultMigrationModel` | string | 引用 `models` | `deepseek-flash` | 迁移用的模型 |
| `defaultImageModel` | string | 引用 `imageModels` | `cogview-4` | 没指定图片模型时用的图片模型 |
| `namingModel` | string | 引用 `models`，可为空 | `null` | 自动起名用的模型（为空就用会话自己的模型） |
| `viewMode` | string | `detailed`、`brief` | `detailed` | 终端回复的显示级别（详细 / 简洁） |
| `autoRefreshTools` | string | `inner-loop-start`、`outer-loop-start`、`off` | `inner-loop-start` | 目录里新增工具、技能、MCP 之后模型何时看得见（`auto-refresh` 插件登记） |

`choices` 那些格是**引用**：写进去的 id 必须在目录里存在，否则报 `default-agent-missing` / `default-model-missing` / `default-image-model-missing`。值为 `null` 在写入时表示"回到默认"（把那一格从文件里删掉），不是写一个 `null` 进去。

## 读写

```
settings.get { workspaceId? }  →  { settings: [ …每格一行… ] }
settings.set { key, value, layer?, workspaceId? }  →  { settings: […] }
```

- `settings.set` 缺省写用户层；写项目层要 `layer: "workspace"` 并给 `workspaceId`（缺 `workspaceId` 会报 input-invalid）。
- `value: null` 表示清掉那一层上的这一格（回到下一层或默认）。
- 写入前按这个字段的类型、取值清单、`range` 校验，不合就报 `input-invalid`，并说清该字段要什么。
- 按值区分两次写的是一格还是两类：`settings.set` 改的是标量；模型目录不在这里改（见下），目录里删掉一个模型时，默认引用会被带着改道。

## 助手定义 `agents/<id>.json`

| 字段 | 含义 |
|---|---|
| `version` | 数据格式代号，当前是 `2`；**少了或不等于 `2` 的文件不会被读取**（日志会说明它像是旧版本留下的）。默认助手那一份如果是这样，启动会直接失败并说明怎么移走 |
| `id` | 与文件名一致；写作 `agents/<id>.json`。id 只能由字母、数字、点、下划线、连字符组成，且不以点、下划线、连字符开头 |
| `name` / `description` | 显示名与说明 |
| `messages` | 预设消息，通常一条 `role: "system"`；新会话历史的开头就是它 |
| `modelId` | 绑定的模型，可为空（落到 `defaultModel`） |
| `permissions` | 三维白名单：`tools` / `skills` / `mcps`，见[能力](capabilities.md) |
| `tokenThresholds` | `{ handoff, guard }` 两条 token 线；装了 `handoff` / `guard` 时两格都必填、且 `handoff` 小于 `guard` |
| `custom` | 出厂那份助手定义的 `messages` 与代码同步；`custom: true` 表示这份被改过、不要再同步 |
| `createdAt` / `updatedAt` | ISO 时间，宿主写文件时带上 |

管理走 `config.agents.list`（无入参，回 `{ definitions }`）/ `get`（`{ agentId }`）/ `create`（`{ definition }`）/ `update`（`{ agentId, change }`）/ `delete`（`{ agentId }`，回 `{ agentId }`）/ `reset`（`{ agentId }`，把出厂那份还原回去）；除 `list` 与 `delete` 之外都回 `{ definition }`。`update` 的 `change` 与库里那份做顶层浅合并，`id` 不可改。

## 模型目录

### 端点

库里 `endpoints` 表按 id 记着：

| 字段 | 含义 |
|---|---|
| `id` / `name` / `description` | 标识与显示 |
| `baseUrl` | 请求地址；缺 `baseUrl` 的端点下面的模型不可用 |
| `apiKey` | 这个端点的密钥 |
| `capabilities.filesApi` | 支持 Files API：本地文件先上传、之后按 file_id 引用（出厂的 `deepseek` 开了这一项） |
| `headers` | 附加请求头 |
| `providerSessionHeader` | 把会话标识带出去的请求头名（出厂的 `opencode-go` 用 `x-opencode-session`） |

出厂的四个端点：`openai`（`https://api.openai.com/v1`）、`bigmodelcn`（`https://open.bigmodel.cn/api/paas/v4`）、`deepseek`（`https://api.deepseek.com/v1`）、`opencode-go`（`https://opencode.ai/inference/go/v1`）。

### 文本模型与图片模型

库里的 `models` / `image_models` 表按 id 记着：

| 文本模型字段 | 含义 |
|---|---|
| `id` / `name` | 标识与显示名 |
| `endpointId` / `modelName` | 走哪个端点、期望的模型名 |
| `family` | 协议族 —— 决定用哪个适配器发请求（见下表） |
| `vision` | 收不收图片输入 |
| `reasoningLevels` | 这个模型可选的思考档位清单（给客户端做选择） |
| `defaultParams` | 请求参数默认值，认 `maxOutputTokens`、`reasoningLevel`、`temperature`、`stop` 四个键，别的键告警忽略 |
| `contextWindow` / `maxOutputTokens` | 声明值 |
| `reasoningVisibility` | `text` / `summary` / `encrypted` |

图片模型字段是 `id` / `name` / `endpointId` / `modelName` / `defaultSize` / `defaultQuality`，自己建的那几条在列表里带 `custom: true`。

出厂文本模型按协议族铺开（id 前缀看得出端点）：OpenAI 那一组默认走 `openai-responses`，智谱那组 `zhipu-chat`，DeepSeek 那组 `deepseek-chat`，`opencode-go:*` 两条走 `opencode-go-chat`。出厂图片模型四个：`cogview-4`、`glm-image`、`cogview-3-flash`、`gpt-image-2`。

当前版本支持的 `family`（`familyNames()` 就是这张表）：

| `family` | 适配器 |
|---|---|
| `chat-completions` | 通用 Chat Completions |
| `openai-chat` | OpenAI Chat Completions |
| `deepseek-chat` | DeepSeek Chat Completions |
| `zhipu-chat` | 智谱 Chat Completions |
| `openai-responses` | OpenAI Responses |
| `opencode-go-chat` | OpenCode Go（Chat 路线） |
| `opencode-go-responses` | OpenCode Go（Responses 路线） |
| `anthropic-messages` | Anthropic Messages |

不在这张表上的 `family` 会在解析模型时报 `model-family-unsupported`，并列出支持的那些。

### 出厂与库里的合并

读目录时把库里的行叠在出厂那份之上：**同 id 以库里那行为准**，库里多出来的 id 排在后面。谁归谁：

- **端点**：出厂四个端点改得了（`models.endpoints.update` 把改动记进库里那行）、删不得（`endpoint-factory-managed`）；还挂着模型或图片模型的端点删除会报 `endpoint-in-use`。填上 `apiKey` 时若还没有 `defaultModel`，这个端点里标了 `primary` 的那个模型会被设成 `defaultModel`。
- **文本模型**：出厂内置的由代码决定，改不了也删不掉；挂在出厂端点（内置目录）上的模型一律不能新建 / 修改 / 删除（`model-on-catalog-endpoint`）。要让模型走别的地址，改那个端点的 `baseUrl`；要加自己的模型，先 `models.endpoints.create` 建一个自己的端点，模型挂在它下面，随你增改删。`reset` 把出厂内置的模型恢复成出厂定义，要求它此刻仍在出厂那个端点上（否则 `model-reset-endpoint-mismatch`）。
- **图片模型**：可以自己新建；出厂内置的可以改（改后带 `custom: true`），但出厂 id 删不掉（`image-model-factory-managed`），自建的可以删。`reset` 把出厂内置的恢复成出厂定义。
- 删掉一个文本模型时，`defaultModel` / `namingModel` 若正指着它，会改到同一端点上剩下的第一个模型；`defaultMigrationModel` 找不到替代者就回出厂默认；项目层设置里指向它的默认值也一起改道。删图片模型时 `defaultImageModel` 同理。

写目录只走这几条过程：

| 组 | 过程 |
|---|---|
| 端点 | `models.endpoints.list` / `create` / `update` / `delete` |
| 文本模型 | `models.text.list` / `create` / `update` / `delete` / `reset` |
| 图片模型 | `models.image.list` / `create` / `update` / `delete` / `reset` |

写完宿主会把目录重读一遍，并刷新活着的会话的模型选择。

## 模型解析（回顾）

1. 会话行上的 `modelId`；
2. 助手定义的 `modelId`；
3. `defaultModel`（按工作区作用域读）。

三级取不到报 `model-missing`；id 不在目录里或端点没有 `baseUrl` 同样报 `model-missing`。请求参数 = 模型的 `defaultParams`，若会话给了有效的 `thinkingLevel`（`off` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`）则覆盖其中的 `reasoningLevel`；给了无效值则告警并照 `defaultParams` 发。

## 凭据

这里有两类秘密，存放位置不同：

| 秘密 | 存哪 | 怎么用 |
|---|---|---|
| 访问令牌（客户端连宿主用） | 库里的 `credentials` 表，只留 SHA-256；本机的明文在 `<数据根>/v2/run/token` | `agents-host token create / list / revoke`；连上来的客户端带 `token` |
| 端点密钥 | 该端点那一行的 `apiKey` | 宿主发请求时用它 |

访问令牌的细节见[宿主](host.md)。`settings.json` 里两类都不放。
