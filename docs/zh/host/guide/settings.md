---
title: 设置、助手定义与模型目录
description: "两层 settings.json 的覆盖规则与常用设置项、助手定义文件、模型目录的新建与删除规则、访问令牌与端点密钥的存放位置"
locale: zh
---

# 设置、助手定义与模型目录

本页说明配置的三类载体与常见修改：标量设置写在两层 JSONC 文件中，助手定义是 `agents/<id>.json`，模型目录（端点、文本模型、图片模型）写在用户级 JSONC 文件 `<数据根>/v2/models.json` 中。字段全表与校验规则见[设置插件参考](../../sdk/plugins/settings.md)、[模型目录参考](../../sdk/plugins/models.md)、[助手定义参考](../../sdk/plugins/agents.md)、[访问凭据参考](../../sdk/plugins/credentials.md)。

## 两层覆盖

| 层 | 文件 | `settings.get` 的 `layer` |
|---|---|---|
| 项目级 | `<工作目录>/.ai-zen/settings.json` | `workspace` |
| 用户级 | `<数据根>/v2/settings.json` | `user` |
| 出厂默认 | 代码中的默认值 | `default` |

读取按 **项目 > 用户 > 出厂** 取值。两份文件都是 JSONC，可写注释；某层无法读取、不是对象或有语法错误时，该层不提供任何字段（错误带行列号写入日志），此时向该层写入返回 `config-unreadable` 且不覆盖原文件。文件中无法识别的键会告警并忽略。

写入通过 `settings.set { key, value, layer?, workspace_id? }`：默认写用户层；写项目层需提供 `layer: "workspace"` 与 `workspace_id`。`value: null` 表示从该层删除该键，取值回落到下一层或出厂值。写入前按字段类型、取值清单与范围校验，不符合时返回 `input-invalid`。

## 常用设置项

| 键 | 取值 | 出厂值 | 作用 |
|---|---|---|---|
| `language` | `en`、`zh` | `en` | 宿主输出（通知、报错、提示）使用的语言 |
| `auto_title` | 布尔 | `true` | 新会话首次回复后是否自动生成会话名称 |
| `max_tool_output` | 数字 | `32768` | 单次工具调用输出提供给模型的最大字符数 |
| `default_agent` | 助手定义 id | `default` | 未指定助手时使用的定义 |
| `default_model` | 模型 id，可为空 | `null` | 会话与助手定义均未指定模型时使用的模型 |
| `default_image_model` | 图片模型 id | `cogview-4` | 未指定图片模型时使用的图片模型 |
| `naming_model` | 模型 id，可为空 | `null` | 自动命名使用的模型；为空时用会话自身的模型 |
| `view_mode` | `detailed`、`brief` | `detailed` | 终端回复的显示级别 |
| `bell_on_idle` | 布尔 | `true` | 一轮结束或需要作答时，若已经十秒没有按键就在终端响铃 |
| `child_reclaim_minutes` | 数字，`0` 起 | `10` | 非主会话的叶子会话空闲多少分钟后只从内存停掉 agent（记录与历史保留）；`0` 表示不回收 |
| `attend_silences_reply` | 布尔 | `true` | 查看子会话（值守）时，是否屏蔽该子会话对父会话的自动回话 |
| `autoRefreshTools` | `inner-loop-start`、`outer-loop-start`、`off` | `inner-loop-start` | 目录中新增工具、技能或 MCP 后模型何时可见 |
| `keep_awake` | 布尔 | `true` | 有启用的定时任务时阻止系统进入空闲睡眠（屏幕照常可关）；关掉则完全交给系统电源设置 |
| `aborted_strategy` | `keep`、`drop` | `keep` | 被中断的回合是保留进下一轮请求（缺的工具结果补一条 `abort` 结果，正文写理由），还是整块丢掉 |
| `default_migration_model` | 模型 id | `deepseek-flash` | 迁移使用的模型 |

`default_agent`、`default_model`、`default_image_model`、`naming_model` 与 `default_migration_model` 属于引用：写入的 id 必须存在于目录中，否则返回 `default-agent-missing` / `default-model-missing` / `default-image-model-missing`。完整字段表与各字段的校验细则见[设置插件参考](../../sdk/plugins/settings.md)。

## 助手定义

每份定义是一个文件，位于 `<数据根>/v2/agents/<id>.json`，文件名即 id（只允许字母、数字、点、下划线与连字符，且不能以点、下划线或连字符开头）。常用字段：

| 字段 | 含义 |
|---|---|
| `version` | 数据格式版本，当前为 `2`；缺失或不等于 `2` 的文件不被读取 |
| `name` | 显示名；不填时用 id |
| `description` | 一句话说明这个定义擅长什么；宜短，它会逐行列进 `create_session` 的 `agent_id` 参数描述 |
| `messages` | 预设消息，至少需要一条 `role: "system"` 的消息（否则写入返回 `agent-system-message-missing`）；新会话历史的开头即为该内容 |
| `model_id` | 绑定的模型，可为空（回退到 `default_model`）；给出时必须是目录中存在的模型，否则返回 `agent-model-missing` |
| `model_params.reasoning_level` | 该定义名下会话的默认思考档位 |
| `permissions` | `tools` / `skills` / `mcps` 三维权限，见[能力概览与权限](./capabilities.md) |
| `token_thresholds` | `{ handoff, guard }` 的 token 阈值，见[会话](./sessions.md) |
| `custom` | 出厂定义的 `messages` 与代码保持同步；`custom: true` 表示已被修改，不再同步 |

常见修改包括更换系统提示词、绑定某个模型、收窄权限与调整阈值；写入通过 `agents.update { agent_id, change }`（与现有定义做顶层浅合并，`id` 不可修改），`agents.list` / `get` / `create` / `delete` 管理其余操作，`agents.reset { agent_id }` 把出厂定义恢复为出厂内容。也可以直接编辑文件，`workspace.reload` 会一并重新读取助手定义。

出厂预装三份定义：`default`（默认助手，简单任务自己做、复杂任务交给别的会话）、`router`（只做读文件与快速只读检查，其余一律派给别的会话；会话只在任务直接相关时复用，否则新建）与 `worker`（只执行任务；工具权限里禁了 `create_session`）。启动引导会为每份预装定义确保文件存在：缺失就补写，损坏的改名归档后写回，`custom: true` 的不动，其余的消息不同则同步出厂消息。

修改定义后，宿主按新定义重启该定义名下运行中的会话：正在执行的回合被中断，排队中的消息保留；**新的系统提示词仅对之后新建的会话生效**。字段校验与错误码见[助手定义参考](../../sdk/plugins/agents.md)。

## 模型目录

模型目录包含端点、文本模型与图片模型，保存在 `<数据根>/v2/models.json`（JSONC，可写注释，权限 `0600`），文档形状为 `{ "endpoints": [...], "text_models": [...], "image_models": [...] }`，每行是一个记录对象（`id` 加该组字段）。出厂条目写在代码中，读取时文件行按 `id` 叠加在出厂条目之上：同 `id` 的行是覆盖，其它 `id` 是自定义，文件独有的行排在出厂条目之后；文件不存在时只提供出厂条目。文件无法读取、不是对象或有语法错误时错误记入日志，目录只提供出厂条目，写入返回 `config-unreadable` 且不覆盖原文件。端点的关键字段是 `base_url` 与 `api_key`，端点缺少 `base_url` 时其下的模型不可用；模型的关键字段是 `endpoint_id`、`model_name` 与 `family`（决定使用哪个适配器发送请求），图片模型另有 `default_size` 与 `default_quality`。

出厂端点已提供地址，只需填写 `api_key`：OpenAI（`openai`）、Anthropic（`anthropic`）、Google Gemini（`google`）、智谱（`bigmodelcn`）、DeepSeek（`deepseek`）、Moonshot Kimi（`moonshot`）、阿里云百炼（`dashscope`）、MiniMax（`minimax`）、xAI（`xai`）、OpenRouter（`openrouter`）与 OpenCode Go（`opencode-go`）。填写密钥时若 `default_model` 尚未设置，宿主会把该端点中标记为 `primary` 的模型设为 `default_model`：

```ts
await client.models.endpoints.update.mutate({ endpoint_id: "deepseek", change: { api_key: "sk-…" } });
```

新增模型遵循以下规则：

- **文本模型**：挂载在出厂端点上的模型一律不能新建、修改或删除（返回 `model-on-catalog-endpoint`）。要让模型使用其他地址，请修改对应端点的 `base_url`；要新增模型，请先用 `models.endpoints.create` 创建自有端点，再把模型挂载其下，即可自由增改删。
- **图片模型**：可以自行新建；出厂内置的图片模型可以修改，但出厂 id 不可删除（返回 `image-model-factory-managed`，修改后仍然如此），自建模型可以删除。
- **端点**：出厂端点可以修改，但不可删除（返回 `endpoint-factory-managed`）；仍挂有文本模型或图片模型的端点删除时返回 `endpoint-in-use`。
- **`reset`**：把条目恢复为出厂定义。文本模型的 `reset` 要求该模型仍位于原出厂端点，否则返回 `model-reset-endpoint-mismatch`；出厂 id 之外的条目没有可恢复的定义。
- **删除的连带调整**：删除文本模型时，`default_model` 与 `naming_model` 若指向它，会改为同一端点上剩余的模型；该端点上已无其他模型时，这两个字段恢复为未设置。`default_migration_model` 找不到替代项时恢复为出厂默认。项目层设置中指向该模型的引用也会一并调整；删除图片模型时的 `default_image_model` 同理。

模型列表不返回 `custom` 字段。目录写入经临时文件加改名完成并保持 `0600`，写完后宿主重新读取目录并刷新运行中会话的模型选择。目录的读写接口见[模型目录参考](../../sdk/plugins/models.md)。

## 凭据

| 凭据 | 存放位置 | 使用方式 |
|---|---|---|
| 访问令牌（客户端连接宿主） | 数据库 `credentials` 表，仅保存 SHA-256 摘要；本机明文位于 `<数据根>/v2/run/token`（权限 `0600`） | `agents-host token create / list / revoke`；客户端连接时在握手参数中携带 `token` |
| 端点密钥 | `<数据根>/v2/models.json` 中端点记录的 `api_key`（文件权限 `0600`） | 宿主发送模型请求时使用 |

两类凭据都不存放在 `settings.json` 中。令牌的创建、列出与撤销见 [agents-host 部署与运维](./index.md)；本机令牌仅在该数据根监听回环地址时自动写入，其他设备需单独创建。凭据的实现细节见[访问凭据参考](../../sdk/plugins/credentials.md)。
