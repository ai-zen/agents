---
title: 会话
description: "工作区与会话的操作、消息投递与队列、状态控制、模型解析与思考档位、记忆、阈值与自动交接、值守、平级会话"
locale: zh
---

# 会话

本页说明如何创建与使用会话：工作区、消息投递、排队与闸、终止与撤回、模型与思考档位、上下文与记忆、阈值与自动交接，以及平级会话。会话过程与字段的全表见[会话插件参考](../../sdk/plugins/session.md)，交接与阈值的细节见[交接插件参考](../../sdk/plugins/handoff.md)、[防护插件参考](../../sdk/plugins/guard.md)。

## 工作区

一个工作区把一个目录绑定到一个 id；会话属于某个工作区，工具的相对路径与 `@` 补全都以该目录为准。

| 操作 | 过程 | 说明 |
|---|---|---|
| 绑定目录 | `workspace.ensure { cwd, name? }` | `cwd` 解析为绝对路径且必须是现有目录（否则返回 `cwd-not-directory`）；已有记录时直接返回，`name` 默认取目录名 |
| 列出与重命名 | `workspace.list` / `workspace.rename { workspace_id, name }` | `workspace.list` 返回 `{ workspaces }` |
| 删除 | `workspace.remove { workspace_id }` | 同时删除其下的会话 |
| 文件清单 | `workspace.files { workspace_id, query? }` | 供 `@` 补全使用，返回 `state: "scanning" \| "ready"` |
| 刷新 | `workspace.reload { workspace_id, tool_change? }` | 重新读取配置与助手定义，重新扫描工具、技能与 MCP；`tool_change: "refresh"` 时把运行中会话的冻结工具清单直接换成当前清单（缺省 `hint`：保留清单、追加差额消息），见[能力概览与权限](./capabilities.md) |

## 创建会话

```
session.create { workspace_id, agent_id? }  →  { session }
```

未指定 `agent_id` 时使用设置项 `default_agent` 指向的助手定义；`default_agent` 为空或其指向的定义不存在时，会话仍会创建，但记录上挂的是占位 id，唤醒后没有系统提示词也没有任何权限（日志中会给出说明，可用 `settings.set` 设置 `default_agent`）。会话创建时即完成模型解析并把 `model_id` 写入记录；`name` 初始为 ISO 时间字符串，`name_source` 为 `default`。创建后会话处于未唤醒状态（`alive: false`），此时不能投递消息；`session.wake` 装配模型、工具与提示词后开始运行，`session.resume` 在唤醒的同时接受一段 `system_prompt`（该过程只接受 `session_id`）。

## 发送消息

```
session.push { session_id, content, priority?, source?, idempotency_key? }  →  { session_id, message_id }
```

- `content` 为字符串或内容块数组（文本与图片）。
- `priority` 取 `high`（默认）或 `low`：`high` 可在当前批次的工具执行间隙被取用，`low` 需等待当前批次全部完成。
- `source` 未指定时按用户本人消息记录；给出非空标签时记录为该标签的自动推送。空字符串属于用法错误。
- `idempotency_key` 为 1 到 255 个字符：同键同文的重复投递不会新增消息，同键不同文返回冲突。

终端客户端中的 `/low <正文>` 即以低优先级发送一条消息。目标会话当前没有运行中的 Agent 时返回 `session-missing`，输入闸关闭时返回 `input-paused`。

## 排队与闸

会话状态取 `working`（批次正在执行）、`pending`（队列中有待取用的输入）、`idle`（无待处理内容）；会话视图另给出 `queued` 与 `alive`。系统提供输入闸与输出闸：输入闸决定是否接收新投递，输出闸决定是否从队列取用消息。

| 操作 | 过程 | 说明 |
|---|---|---|
| 查看队列 | `session.inbox { session_id }` | 返回 `{ entries }` |
| 清空队列 | `session.clearInbox { session_id }` | 返回被清除的条数 |
| 开关闸 | `session.gates { session_id, input_paused?, output_paused? }` | 返回更新后的会话视图 |
| 继续执行 | `session.continue { session_id }` | 打开输出闸，让队列中的输入被取用，返回 `{ session }` |

## 终止、撤回与整理

| 操作 | 过程 | 作用 |
|---|---|---|
| 取消 | `session.cancel` | 中断在途请求；队列中的条目保留，之后可继续执行 |
| 关闭 | `session.close` | 终止 Agent 并使队列失效；会话记录与历史保留，可由 `session.wake` 继续使用 |
| 删除 | `session.delete` | 删除会话记录、消息与素材，不可恢复 |
| 撤回 | `session.rewind { message_id }` | 撤回该消息之后的部分，返回被撤回的内容与条数；会话不在运行时返回 `session-missing`，当前仍在执行时返回 `session-busy`，撤回点不是用户消息时返回 `input-invalid` |
| 重命名 | `session.rename { session_id, name }` | 名称去除首尾空白后为空时返回 `input-invalid` |
| 置顶 | `session.pin { session_id, pinned? }` | 不传 `pinned` 表示取反 |
| 重新命名 | `session.retitle { session_id }` | 由模型根据对话重新起名，返回 `{ session }`（新名字与 `name_source: "auto"` 在行上；未起成时另带 `why`，取 `model-gave-nothing` 或 `row-changed`） |

自动命名在一个回合成功结束后执行，且只对名称仍为初始 ISO 时间字符串、`name_source` 为 `default` 且只有一条用户消息的会话生效；它受设置项 `auto_title` 控制，使用 `naming_model`（未设置时用会话自身的模型）发送一次非流式请求，要求返回不超过 60 个字符、6 个词的名称。`session.cost` 返回该会话名下的消息与素材数量。

## 模型解析与思考档位

会话使用的模型按三级解析：**会话的 `model_id` > 助手定义的 `model_id` > 设置项 `default_model`**。三级均无法解析时返回 `model-missing`；模型不在目录中或端点缺少 `base_url` 同样返回 `model-missing`；`family` 当前不受支持时返回 `model-family-unsupported`。

思考档位同样按三级取值：**会话的 `reasoning_level` > 助手定义的 `model_params.reasoning_level` > 模型的 `default_params.reasoning_level`**。内核接受的取值为 `off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`；记录中存有内核不接受的取值时不使用该值、记录一条告警，并按未设置档位发送请求。

```
session.setModel { session_id, model_id?, reasoning_level? }  →  { session }
```

模型未声明任何思考档位时设置档位返回 `reasoning-level-unavailable`，档位不在模型声明的清单中返回 `reasoning-level-invalid`。两个参数都未提供属于用法错误。

## 上下文与记忆

会话历史在创建时确定开头，之后仅在末尾追加：助手定义的 `messages` 副本；根会话（`lineage` 为 `null`）追加一条隐藏的记忆消息；每个会话（主会话与子会话都一样）追加一条隐藏的 system 消息写明自己的 session id（`Your session id is <id>.`，来源标签为 `session id`）；调用方提供 `system_prompt` 时再加一条隐藏消息。前缀保持不变，以便服务方命中前缀缓存。一次性调用（`session.runOnce`）没有会话，不注入会话 id 消息。

记忆文件位于 `<数据根>/v2/memory/memory.md`，**仅在创建会话时读取一次**，超过 4096 个字符时只取前 4096 个字符并说明截断。记忆消息同时告知模型：对记忆的修改在之后新建的会话中生效，对当前会话不生效。需要让记忆立即生效时，请新建会话或对根会话执行交接（交接会重新读取记忆）。由其他会话创建的会话（`lineage` 非 `null`）不注入记忆消息，创建、交接都一样。

修改助手定义后，宿主会向该定义名下运行中的会话发送 `agent-reloaded` 通知并按新定义重启它们：正在执行的回合被中断，排队中的消息保留；新的系统提示词仅对之后新建的会话生效。

## 阈值与自动交接

两项阈值均以绝对 token 数计量，比较对象是最近一条 assistant 消息的 `usage.prompt_tokens`：交接线出厂值 `400000`，防护线出厂值 `800000`。取值顺序为 **会话上的阈值 > 助手定义中的 `token_thresholds` > 出厂值**。用量达到防护线时下一次请求被拦截，并返回说明已用多少、阈值是多少的消息；该拦截由 `guard` 插件提供，`agents-host` 已装配该插件，自建宿主未安装时不会拦截。

- 助手定义中写入 `token_thresholds: { handoff: 400000, guard: 800000 }`；安装 `handoff` 时 `handoff` 必填数字，安装 `guard` 时 `guard` 必填数字（缺少返回 `agent-thresholds-missing`），两者同时给出时 `handoff` 必须小于 `guard`（否则返回 `agent-thresholds-inverted`）。
- 单个会话用 `session.updateThresholds { session_id, handoff_threshold, guard_threshold }` 覆盖；两个阈值字段都必须传入（不修改时传 `null`，表示该字段恢复为定义值或出厂值）。

自动交接由会话上的开关 `ext.handoff.auto_handoff` 决定，取 `off`（关闭）、`on`（开启）或 `smart`（智能）；缺省值为主会话 `off`、由其他会话创建的子会话 `smart`。空闲时若用量超过交接线且未达到防护线：开关为 `on` 时直接发起自交接（`mode: "self"`）；开关为 `smart` 时，无人值守的会话直接发起自交接，有人值守的会话在会话上挂载一张表单询问；开关为 `off` 时同样挂载表单询问。表单给出自交接 / 独立交接 / 不交接（`blocking: false`），选择过「不交接」的会话之后不再询问。开关可用 `session.updateAutoHandoff { session_id, auto_handoff }` 修改。

手动发起交接：

```
handoff.start { session_id, mode? }  →  { session }
```

`mode` 取 `self`（默认）或 `summary`，它决定文档由谁撰写：`self` 由该会话自身的 Agent 在停止当前工作后撰写，可用工具核实磁盘状态；该轮只放行写入交接文档的 `write`，其余写操作（`edit`、`batch_edit`）会被拦截并说明原因。`summary` 另行发起一次调用，把序列化后的历史交给模型，不使用当前会话的工具。文档写成后即换手：除预设消息外的历史移入新的存档会话，当前会话继续。不带参数执行 `/handoff` 时，客户端会先询问用哪种模式。发起交接要求会话当前未运行且队列为空，否则返回 `handoff-busy`；输出闸关着也能交接，交接后输出闸重新开启；`handoff.status` 查看状态（返回 `{ session }`，`handing_off` 在会话视图上），`handoff.cancel` 退出交接状态并返回 `{ session }`。

换手完成后：当前会话保留预设消息、一条指向文档路径的隐藏断点消息、重新读取的记忆（仅根会话）、一条重新插回的隐藏会话 id 消息（`Your session id is <id>.`，写明当前会话自己的 id），以及一条高优先级提示（来源标签 `handoff-resume`，写明旧存档会话 id，若有还带更早的存档链），要求先阅读文档再继续工作；被移出的历史保存在新的存档会话中（同工作区、同模型、同 `lineage`，`name_source` 为 `handoff`，不再接收新消息），其历史尾部会追加一条可搜索的 system 消息 `This session has been archived; its session id is <archived_id>.`（来源标签 `archive`）。换手时冻结的工具清单也刷新为当前装配的一份（原先的工具差额消息已随旧历史归档）。交接文档写入 `<工作目录>/.ai-zen/handoffs/<YYYYMMDD-HHMMSS>.md`，小于 400 字节视为未生成。

换手同时写入存档指针（无结构迁移）：新的存档会话行带 `archived_at`（换手时刻）与 `handoff_from`（更早一代存档的 id，没有则 `null`）；当前会话行的 `handoff_from` 指向这个新存档 id，沿 `handoff_from` 往回走就是完整存档链。恢复提示里写明本次接手的存档会话 id 与更早的存档链（若有），并告知可用 `find_session_content` / `read_session_content` 检索旧会话内容。存档会话尾部的存档说明不是隐藏消息，`find_session_content` 搜得到，`read_session_content` 也读得到；当前会话自己的 id 由上下文里的会话 id 消息给出，恢复提示不重复。

存档会话与普通会话存在同一份 `sessions` / `session_messages` 记录里，`session.list` 照常列出它们；「一切都还在」的边界在删除：`session.delete` 与 `workspace.remove` 会连同其下的存档会话与消息一并删除，素材也只在仍被任何会话引用时保留。

## 值守

会话视图的 `attended` 表示该会话当前是否有人值守。它只在内存中，不写入会话记录，默认 `false`。

| 操作 | 过程 | 说明 |
|---|---|---|
| 置位与撤销 | `session.attend { session_id, attended }` | 返回 `{ session }`；以调用方的连接为身份 |

- 客户端在用户直接与该会话沟通时置位，离开时撤销。
- 多条连接可以同时值守同一个会话，全部撤销后才算无人值守；连接断开时，宿主清掉该连接持有的全部值守。`session.close` 与 `session.delete` 也清掉该会话的值守。
- 有人值守的影响：自动交接开关为 `smart` 的会话改为询问而不是直接发起交接；设置项 `attend_silences_reply` 为 `true`（缺省）时，子会话的回答不再回投给创建它的会话（见[平级会话](#平级会话)），设为 `false` 则照常回投。

## 子会话回收

非主会话中处于存活会话树叶子位置的会话（没有运行中的子会话）空闲超过设置项 `child_reclaim_minutes` 分钟后会被自动回收：只停掉该会话运行中的 agent（与 `session.close` 相同），会话记录、消息与历史保留，需要时可再唤醒。正在运行、有人值守或正在交接的会话不回收；主会话无论空闲多久都不回收。子会话被回收后，在它下面运行过的子会话成为叶子，从那一刻起按同样规则计时。该设置以分钟计，缺省 `10`，`0` 表示不回收。

手动回收：`session.gc`（终端客户端的 `/gc`）立即回收当前空闲、无人值守、不在交接中的非主叶子子会话，不看空闲时限，也不看 `child_reclaim_minutes` 是否为 `0`；主会话不动。子会话被回收后上面的子会话在下一次回收时才成为叶子。

## 平级会话

一个会话可以创建另一个会话并行执行任务，也可以向已有会话投递消息。相关工具由 `peer-sessions` 插件提供：

| 工具 | 作用 |
|---|---|
| `create_session` | 创建新会话并投递一条消息（`prompt`、`agent_id`、`label`、`cwd`），创建完成即返回；`cwd` 指定另一个已存在目录作为新会话的工作区（已有工作区复用，否则新建），不传沿用调用方工作区 |
| `post_message` | 向已有会话投递一条消息 |
| `read_session_status` | 查看会话当前状态与最近一次回答的摘要（截断到 300 字符） |
| `wake_session` | 唤醒空闲会话，可同时投递一条消息 |
| `update_session` | 修改会话名称或 `lineage`（换成另一个父会话，或设为 `null` 升格为主会话）；不限归属，知道 `session_id` 即可 |

创建者即「主人」：新会话的 `lineage` 指向创建它的会话，**其回答会自动回投给主人**，主人无需轮询；有人值守的子会话是例外，值守期间它的回答留在自己那里，不回投给主人。向并非自己创建的会话发送消息时，回答仍回到该会话的主人，发送方可用 `read_session_status` 查询一次。创建与发送都不限层级；无法解析模型时 `create_session` 与 `wake_session` 返回 `model-unresolved`，向没有 Agent 或已删除的会话发送消息时 `post_message` 返回 `dead` / `gone` / `paused`；`create_session` 的 `agent_id` 无对应定义时返回 `agent-missing`，`cwd` 不是已存在目录时返回 `workspace-missing`。一次性调用（`session.runOnce`）没有会话，不提供这些工具。细节见[平级会话参考](../../sdk/plugins/peer-sessions.md)。
