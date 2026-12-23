# 模型目录

模型目录包含端点、文本模型与图片模型，均保存在数据库中并由代码提供出厂条目。读取目录时，数据库记录叠加在出厂条目之上：**同 id 以数据库记录为准**，数据库独有的 id 排在后面。

## 端点

数据库中的 `endpoints` 表按 id 保存：

| 字段 | 含义 |
|---|---|
| `id` / `name` / `description` | 标识与显示信息 |
| `baseUrl` | 请求地址；缺少 `baseUrl` 的端点下的模型不可用 |
| `apiKey` | 该端点的密钥 |
| `capabilities.filesApi` | 支持 Files API：先上传本地文件，再按 file_id 引用（出厂 `deepseek` 端点已开启） |
| `headers` | 附加请求头 |
| `providerSessionHeader` | 用于传递会话标识的请求头名称（出厂 `opencode-go` 使用 `x-opencode-session`） |

出厂端点：`openai`（`https://api.openai.com/v1`）、`bigmodelcn`（`https://open.bigmodel.cn/api/paas/v4`）、`deepseek`（`https://api.deepseek.com/v1`）、`opencode-go`（`https://opencode.ai/inference/go/v1`）。

## 文本模型与图片模型

数据库中的 `models` / `image_models` 表按 id 保存：

| 文本模型字段 | 含义 |
|---|---|
| `id` / `name` | 标识与显示名称 |
| `endpointId` / `modelName` | 所属端点与发给端点的模型名 |
| `family` | 协议族，决定使用哪个适配器发送请求（见下表） |
| `vision` | 是否接受图片输入 |
| `reasoningLevels` | 该模型可选的思考档位清单（供客户端展示） |
| `defaultParams` | 请求默认参数，支持 `maxOutputTokens`、`reasoningLevel`、`temperature`、`stop`，其他键会告警并忽略 |
| `contextWindow` / `maxOutputTokens` | 声明值 |
| `reasoningVisibility` | `text` / `summary` / `encrypted` |

图片模型字段为 `id` / `name` / `endpointId` / `modelName` / `defaultSize` / `defaultQuality`；模型列表不返回 `custom` 字段（该标记只出现在目录文档中，用于标明数据库里已有对应记录）。

出厂文本模型按协议族分布（id 前缀可区分端点）：OpenAI 一组默认使用 `openai-responses`，智谱一组使用 `zhipu-chat`，DeepSeek 一组使用 `deepseek-chat`，`opencode-go` 一组绝大多数使用 `opencode-go-chat`，其中 `opencode-go:gpt-5.6-luna` 与 `opencode-go:gpt-6-luna` 使用 `opencode-go-responses`，`opencode-go:claude-haiku-5-5` 使用 `anthropic-messages`。出厂图片模型：`cogview-4`、`glm-image`、`cogview-3-flash`、`gpt-image-2`。

当前版本支持的 `family`（即 `familyNames()` 的返回值）：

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

不在上述列表中的 `family` 会在解析模型时返回 `model-family-unsupported`，并列出支持的取值。

## 出厂条目与数据库记录

- **端点**：出厂端点可以修改（`models.endpoints.update` 将修改存入数据库记录），不可删除（`endpoint-factory-managed`）；仍挂有文本模型或图片模型的端点删除时返回 `endpoint-in-use`。填写 `apiKey` 时若尚未设置 `defaultModel`，该端点中标记为 `primary` 的模型会被设为 `defaultModel`。
- **文本模型**：出厂内置模型由代码决定，不可修改或删除；挂载在出厂端点（内置目录）上的模型一律不能新建、修改或删除（`model-on-catalog-endpoint`）。如需让模型使用其他地址，请修改对应端点的 `baseUrl`；如需新增模型，请先通过 `models.endpoints.create` 创建自有端点，再将模型挂载其下，即可自由增改删。`reset` 将出厂内置模型恢复为出厂定义，要求该模型仍位于原出厂端点（否则返回 `model-reset-endpoint-mismatch`）。
- **图片模型**：可自行新建；出厂内置模型可修改，但出厂 id 不可删除（`image-model-factory-managed`，修改后仍然如此），自建模型可以删除。`reset` 将出厂内置模型恢复为出厂定义。
- 删除文本模型时，若 `defaultModel` / `namingModel` 指向该模型，会改为同一端点上剩余的第一个模型；`defaultMigrationModel` 找不到替代项时恢复为出厂默认；项目层设置中指向该模型的默认值也会一并调整。删除图片模型时的 `defaultImageModel` 同理。

## 目录写入接口

| 组 | 过程 |
|---|---|
| 端点 | `models.endpoints.list` / `create` / `update` / `delete` |
| 文本模型 | `models.text.list` / `create` / `update` / `delete` / `reset` |
| 图片模型 | `models.image.list` / `create` / `update` / `delete` / `reset` |

写入完成后，宿主会重新读取目录，并刷新运行中会话的模型选择。

## 模型解析

1. 会话记录中的 `modelId`；
2. 助手定义中的 `modelId`；
3. `defaultModel`（按工作区作用域读取）。

三级均无法解析时返回 `model-missing`；id 不在目录中或端点缺少 `baseUrl` 时同样返回 `model-missing`。请求参数取模型的 `defaultParams`；若会话提供了有效的 `thinkingLevel`（`off` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`），则覆盖其中的 `reasoningLevel`；提供了无效值时告警，并按 `defaultParams` 发送。
