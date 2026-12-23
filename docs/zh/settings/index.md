# 设置

配置分为两类，存储与修改方式不同：

- **设置**：若干标量字段，写在两份 JSONC 文件中（用户级与项目级）；
- **模型目录**（端点、文本模型、图片模型）：数据库中的实体，拥有 id，支持新增、修改与删除，出厂条目由代码提供。

助手定义保存在 `agents/<id>.json` 中，见[助手定义](agents.md)；MCP 配置保存在 `mcp.json` 中，见 [MCP](../capabilities/mcp.md)。

## 两层 JSONC

| 层 | 文件 | `settings.get` 中的 `layer` |
|---|---|---|
| 项目级 | `<项目>/.ai-zen/settings.json` | `workspace` |
| 用户级 | `<数据根>/v2/settings.json` | `user` |
| 出厂默认 | 代码中的 `default` | `default` |

读取时按 **项目 > 用户 > 出厂** 的顺序取值：项目层设置了该字段则使用项目层，否则使用用户层，最后使用出厂值。两份文件均为 JSONC，支持注释；若文件无法读取、不是对象或存在语法错误（会报告行号与列号），该层不提供任何字段，并分别报告一次原因；报错状态下向该层写入会被拒绝（`config-unreadable`），不会覆盖原文件。文件中无法识别的键会告警并指明键名，读取时忽略。

## 设置字段

内核与插件共登记以下字段（`settings.get` 会一并列出 `key` / `type` / `values` 或 `choices` / `range` / `default` / `label` / `value` / `layer`；`label` 由宿主按当前语言翻译，客户端收到的是对应语言的文案）：

| 键 | 类型 | 取值 / 引用 | 出厂 | 作用 |
|---|---|---|---|---|
| `language` | string | `en`、`zh` | `en` | 宿主输出（通知、报错、提示）使用的语言 |
| `autoTitle` | boolean | — | `true` | 新会话首次回复后是否自动生成会话名称 |
| `maxToolOutput` | number | `min: 1` | `32768` | 单次工具调用输出提供给模型的最大字符数 |
| `abortedMessageStrategy` | string | `keep`、`drop` | `keep` | 请求中断时是否保留模型已输出的内容 |
| `abortedToolRoundStrategy` | string | `fill`、`drop` | `fill` | 中断时工具调用组的处理方式 |
| `defaultAgent` | string | 引用 `agents` | `default` | 未指定助手时使用的助手定义 |
| `defaultModel` | string | 引用 `models`，可为空 | `null` | 会话与助手定义均未指定模型时使用的模型 |
| `defaultMigrationModel` | string | 引用 `models` | `deepseek-flash` | 迁移使用的模型 |
| `defaultImageModel` | string | 引用 `imageModels` | `cogview-4` | 未指定图片模型时使用的图片模型 |
| `namingModel` | string | 引用 `models`，可为空 | `null` | 自动命名使用的模型（为空时使用会话自身的模型） |
| `viewMode` | string | `detailed`、`brief` | `detailed` | 终端回复的显示级别（详细 / 简洁） |
| `autoRefreshTools` | string | `inner-loop-start`、`outer-loop-start`、`off` | `inner-loop-start` | 目录中新增工具、技能或 MCP 后模型何时可见（由 `auto-refresh` 插件登记） |

带 `choices` 的字段属于**引用**：写入的 id 必须存在于目录中，否则返回 `default-agent-missing` / `default-model-missing` / `default-image-model-missing`。写入值 `null` 表示「恢复默认」（即从文件中删除该字段），而非写入 `null`。

## 读写设置

```
settings.get { workspaceId? }  →  { settings: [ …每个字段一行… ] }
settings.set { key, value, layer?, workspaceId? }  →  { settings: […] }
```

- `settings.set` 默认写入用户层；写入项目层需指定 `layer: "workspace"` 并提供 `workspaceId`（缺少 `workspaceId` 时返回 `input-invalid`）。
- `value: null` 表示清除该层的该字段（恢复为下一层或默认值）。
- 写入前会按字段类型、取值清单与 `range` 校验，不符合时返回 `input-invalid`，并说明字段要求。
- `settings.set` 仅修改标量字段；模型目录不通过该过程修改（见[模型目录](models.md)）。目录中删除模型时，默认引用会自动调整。

## 凭据

密钥按用途存放于不同位置：

| 密钥 | 存放位置 | 使用方式 |
|---|---|---|
| 访问令牌（客户端连接宿主使用） | 数据库中的 `credentials` 表，仅保存 SHA-256 摘要；本机明文位于 `<数据根>/v2/run/token` | `agents-host token create / list / revoke`；客户端连接时携带 `token` |
| 端点密钥 | 该端点记录的 `apiKey` | 宿主发送请求时使用 |

访问令牌的操作说明见[运行环境](../host/runtime.md)。上述密钥均不存放在 `settings.json` 中。
