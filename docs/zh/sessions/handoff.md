# 阈值与交接

会话接近上下文上限时，可以通过交接将工作移入一份新上下文：系统先生成交接文档，再决定是否切换会话。

## 阈值与防护

阈值均以**绝对 token 数**计量，统计对象为最近一条 assistant 消息的 `usage.prompt_tokens`：

| 阈值 | 出厂值 | 达到后的行为 |
|---|---|---|
| 交接线 `handoff` | `400_000` | 空闲时触发交接（先询问还是直接切换取决于 `autoHandoff`） |
| 防护线 `guard` | `800_000` | 下一次请求被拦截，并返回说明：已用多少、阈值是多少 |

取值顺序为：**会话上的阈值 > 助手定义中的 `tokenThresholds` > 出厂值**。

- 在定义文件中写入 `tokenThresholds: { handoff: 400000, guard: 800000 }`。两个字段各自受所属插件校验：安装 `handoff` 时 `tokenThresholds.handoff` 必填数字，安装 `guard` 时 `tokenThresholds.guard` 必填数字，缺少时返回 `agent-thresholds-missing`；同时给出两者时 `handoff` 必须小于 `guard`，否则返回 `agent-thresholds-inverted`。
- 单个会话可通过 `session.updateThresholds { sessionId, handoffThreshold, guardThreshold }` 覆盖，传入 `null` 表示该字段恢复为定义值或出厂值。若没有任何字段定义防护线，则防护不启用。
- `session.gates` 等操作不影响这两项阈值；阈值仅在回合边界判断。

## 自动交接

`ext.handoff.autoHandoff` 是会话上的开关：根会话默认为 `false`（创建会话时），由其他会话创建的会话默认为 `true`。

- 空闲时若用量**超过**交接线且未达到防护线（达到防护线时不会自动交接，而是直接拦截）：开关开启时直接发起一次自交接（`mode: "self"`，`kind: "swap"`）；开关关闭时在会话上挂载一张表单询问用户（自交接 / 独立交接 / 不交接，三选一，`blocking: false`）；用户选择过「不交接」的会话之后不再询问。
- 开关可通过 `session.updateAutoHandoff { sessionId, autoHandoff }` 修改。

## 发起交接

```
handoff.start { sessionId, mode?, kind? }  // mode: self（默认）| summary；kind: swap（默认）| document
handoff.status { sessionId }  →  { handingOff }
handoff.cancel { sessionId }  →  { cancelled }
```

| 方式（`kind`） | 作用 |
|---|---|
| `kind: "document"` | 仅生成交接文档，会话的记忆与历史不变 |
| `kind: "swap"`（默认） | 生成文档后换手：除预设消息外的历史移入新的存档会话，当前会话继续使用 |

| 执行方式（`mode`） | 说明 |
|---|---|
| `mode: "self"`（默认） | 由该会话自身的 Agent 在停止当前工作后撰写文档，可用工具核实磁盘上的实际状态；此轮仅放行「撰写该文档」的写操作，其他写工具（`write` / `edit` / `batch_edit`）会被拦截并说明原因 |
| `mode: "summary"` | 另行发起一次调用，将序列化后的历史传入并生成文档，不使用当前会话的工具 |

发起交接要求会话当前未运行且队列为空；`self` 还要求输出闸开启，否则返回 `handoff-busy` / `handoff-output-paused`。

交接文档保存在 `<cwd>/.ai-zen/handoffs/<YYYYMMDD-HHMMSS>.md`，小于 400 字节视为未成功生成（`MIN_HANDOFF_BYTES`）。文档结构取自技能目录中 id 为 `handoff` 的技能；找不到时使用内置模板。

## 换手之后

换手（`swap`）完成后：

- 当前会话（`id` 不变）仅保留预设消息、一条指向文档路径的隐藏断点消息、**重新读取的记忆**，以及一条高优先级提示（来源标签 `handoff-resume`），要求 Agent 先阅读文档再继续工作；
- 被移出的历史保存在新的**存档会话**中：同工作区、同模型、同 `lineage`，`nameSource` 为 `handoff`，`autoHandoff` 关闭，不再接收新消息；
- 上述预设消息保持不变，记忆按同一份文件重新读取；文件未变化时内容完全一致，前缀缓存仍然命中。

## 通知与中断

失败与取消均会发送通知（`handoff-failed` / `handoff-cancelled` / `handoff-document`）；`handoff.cancel` 退出交接状态，历史不变。撰写文档的会话会关闭输出闸，并在结束（成功、失败或取消）后重新开启；仅当用户主动停止该轮（`session.cancel` / `agent.abort()`，此情况不算取消交接，按 `handoff-failed` 报告）时，输出闸保持关闭，需要显式继续。
