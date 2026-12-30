# PRD

AI-Zen Agents 是一台跑在本机的 agent 宿主。它在一个数据根里管会话、项目、消息与素材，通过一条 WebSocket（tRPC）给终端和桌面客户端提供服务，也能用 ACP 接进编辑器。Agent 的行为由 `@ai-zen/agents-core` 提供，业务全部在 `@ai-zen/agents-sdk`，命令行与产品装配在 `@ai-zen/agents-host`。技术结构见 [`TRD.md`](TRD.md)。

## 会话

- **一段会话**有 id、名字、所属项目（工作目录）、模型、助手定义、血缘（由哪段会话创建，可空）与状态。
- **排队区（inbox）** 收所有投进来的消息：用户输入、别的会话递来的话、后台任务回来的结果、交接后的提示。条目带优先级：`high` 在当前批的工具调用之间就会被取走，`low` 等当前批跑完。
- **状态** 只有三格：`working`（有一批在手上）、`pending`（没在跑，队列里有东西）、`idle`（空）。另外两个独立的开关是输入闸（关了拒收新条目）与输出闸（关了不再取件）。
- **中止、停止、杀死**：`abort` 掐掉在途请求与工具并关输出闸（还能继续）；`stop` 排空队列后结束；`kill` 立即结束并作废队列。
- **复盘**：下一次请求前修复历史里半截的 assistant 消息与没配对的工具结果。被打断的回合留不留（`keep` / `drop`）与被中断的工具结果怎么归（补一条 `abort` 结果带理由 / 出列）是两项设置；被中断的消息照常发给模型，模型据此收尾。
- **历史** 在会话创建时写入：系统提示与用户级记忆落成消息行，之后改定义只影响新会话。
- **会话列表与详情** 由 `session.list` / `session.open` / `session.watch` 等过程给出；`session.update` 是一段会话的实时事件流（消息片、状态、工具、通知、表单、交接等）。

## 模型与配置

- **端点**（`models.endpoints.*`）：名字、base_url、api_key、自定义请求头、上下文标识头、一组模型。出厂端点写在代码里（`packages/sdk/src/factory/`），用户自建的写在 `<数据根>/v2/models.json`（JSONC、权限 `0600`）的 `endpoints` 数组里，列表读口按 id 合并出厂与文件两份。
- **文本模型**（`models.text_models.*`）与**图片模型**（`models.image_models.*`）：归属于端点，带上下文窗口、模态、推理档位等；可 `reset` 回出厂值。
- **模型解析**：会话行上的模型优先，其次助手定义，最后全局兜底；详情见 [`TRD.md`](TRD.md)。
- **设置**（`settings.get` / `settings.set`）：不是数据、是偏好。两层文件 `<数据根>/v2/settings.json` 与 `<项目>/.ai-zen/settings.json`（项目覆盖数据根，按格合并），JSONC。核心十格：`language`、`auto_title`、`max_tool_output`（默认 32768 字符）、`aborted_strategy`、`default_agent`、`default_model`、`default_migration_model`、`default_image_model`、`naming_model`、`view_mode`（`detailed` / `brief`）。插件可登记自己的格（`autoRefreshTools`）。未知的键不删不改，但会被点名一次；坏文件按默认值跑，不改写原文件。

## 工具与能力

- **内置工具十把**：`cwd`、`read`、`inspect_file`、`write`、`edit`、`batch_edit`、`exec`、`spawn`、`view_image`、`generate_image`；另有 `async_exec` 与 `async_cancel` 两把后台任务工具（由 `async-tasks` 插件给出）。定时任务由 `schedules` 插件给出 `schedule_create` / `schedule_list` / `schedule_update` / `schedule_delete`，并允许用户在客户端管理同一份任务。`exec` 在 POSIX 走 `/bin/sh`，在 Windows 走 PowerShell；`async_exec` 立刻返回一个任务，完成后把结果作为一条消息投回会话。
- **按需加载**：`skills`（`load_skill`）、MCP（`load_mcp` / `call_mcp_tool` / `read_mcp_resource` / `get_mcp_task_result` / `cancel_mcp_task`）、平级会话（`create_session` / `post_message` / `read_session_status` / `wake_session`）、用户工具（项目目录里的 `.js` / `.mjs` 脚本）。
- **权限** 按三个维度写 allow / deny：`tools` / `skills` / `mcps`。被拒的能力根本不会出现在模型看到的清单里。
- **列出与可用性**：工具会按模型模态（视觉 / 出图）与会话形态（一次性会话摘掉需要后台回调的工具）过滤。
- **工具清单的变更**：会话记住自己发出去的工具声明（`sent_tools`），刷新工具时原地替换可派发的那份清单，并把差额写成一条隐藏消息，不改请求前缀。
- **未知工具**：模型调用不存在的工具时走 `unknownTool` 管线；提示插件会回一句，并解析 `mcp__<server>__<method>` 别名。
- **扫盘闸**：`exec` / `async_exec` / `spawn` 里扫全盘或递归扫 `node_modules` 的命令会被拒，并告诉模型怎么改（命令里写 `ALLOW_NODE_MODULES` 可放行）。
- **输出上限**：一次工具输出超过 `max_tool_output` 会被截断成警告加预览（`exec` 等把全文写到临时文件）。

## 交接与防护

- **交接**：会话上下文快满时，在空闲那一刻由一个干净的一次性 agent 写一份交接文档（目标、现状、做完与没做、关键决定、限制、改过的文件、下一步），本会话读它接着干，旧的那段历史挪进一段存档会话。
- **两条阈值**（会话上可设，助手定义里给缺省值：出厂交接线 `400_000`、防护线 `800_000` token）：输入用量到硬线时这次请求不发，并留一条通知说清用量与阈值。两条都是绝对 token 数，不按窗口折算。
- **自动交接**由助手的开关决定；也可以手动 `/handoff`（只出文档）或 `/migrate`（写完就换手），不带参数时先问用哪种交接方式。交接写文档那一段把输出闸关上（输入闸照收），成功或失败收尾后都打开；只有用户把这一轮掐停时（`session.cancel`，那不算取消交接）闸留在关闭，等显式继续。
- **平级会话**：一段会话可以另开一段正常会话（`create_session`）或给已有会话递话（`post_message`），双向、不等待；子会话也能继续开子会话，回音按血缘回到直接上级。

## 记忆、附件、通知、搜索

- **用户级记忆**：`<数据根>/v2/memory/memory.md`，只在新会话创建时注入一次（写成一条隐藏系统消息），也随交接再注入一次。不做自动蒸馏。
- **附件**：`asset.upload` 上传（上限 4MB，超了直接报错、不截断），原样入库；发给模型时按模型能读的类型重建（图片可带宽高与标签，PDF 等按文本或文件段）。素材在没有任何会话或消息引用时才删。
- **通知**（`notice.*`）：有语气（信息 / 警告 / 成功 / 错误）、可带寿命（秒数到点消失）、可持久；一段会话只留一条同因的通知，免得刷屏。
- **表单**（`form.*`）：需要人回答的问题挂在会话上，只活在内存里；答了就办，不跨重启。
- **崩溃记录**：`session.agentFailed` 时把当时的消息写到 `<数据根>/v2/logs/crash/`，并留一条通知。
- **搜索**：`search.messages` / `search.sessions`，走 SQLite FTS。
- **语言与文案**：宿主侧一份语言（`language` 设置），文案在产生处渲染；跨线的句子是中文成品句，进程日志与内部事故留英文。

## 错误

跨线的失败是一个 `HostError`：一个分类（`invalid-params` / `not-found` / `unsupported` / `unauthorized` / `busy` / `internal`）加一个业务码（如 `session-missing`、`unsupported` 上的 `lifecycle-missing`），带一句给人看的话与可选细节。分类由唯一码表 `HOST_ERROR_CODES` 从码派生；tRPC 那一帧上分类映到它自己的码，业务码与分类挂在 `data.hostCode` / `data.hostCategory`。

## 客户端接口

- **tRPC over WebSocket**：各域与插件各自有一份 tRPC 路由表（见 [`TRD.md`](TRD.md)），握手 `host.initialize` 交回全部路由名、已装服务名与版本。凭证在握手帧里交（`connectionParams: { token }`），每条本地连接读 `<数据根>/v2/run/token`；对外的机器（`--public`）不写这个文件，用 `agents-host token create` 造。
- **ACP**：`agents-host acp` 在 stdio 上说 ACP，经已开的 App 进出；支持会话建立 / 恢复 / 删除、模型与思考档位选项、系统提示、图片、表单（elicitation）、用量与子会话更新、通知。
- **发现文件** `<数据根>/v2/run/host.json`（pid、url、版本、数据根、起于何时）与升级 pin `<数据根>/v2/run/next-version.json`。

## 明确不做

- 不做多机复制、不做消息队列语义（不重投、不对账）、不做端点密钥加密；要隔离密钥就指向自己的网关。
- 不做旧数据迁移：旧版本写在数据根第一层的文件不读、不迁、不动。
- 不按「以后可能有用」预留结构。
