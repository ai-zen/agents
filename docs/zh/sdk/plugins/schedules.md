# 定时任务（schedules）

`SchedulesPlugin` 挂载 `app.schedules`、注册来源 `schedules` 并提供 `schedule.create` / `schedule.list` / `schedule.update` / `schedule.delete` 路由，同时提供 `schedule_create`、`schedule_list`、`schedule_update`、`schedule_delete` 四个工具：定时任务在某个时刻把一条消息投给一个目标会话，或为它新建一个会话。用户可以在客户端管理定时任务，agent 也可以给自己排期。需要定时触发消息或会话时装配该插件。

## 提供内容

| 项 | 值 |
|---|---|
| 导出 | `SchedulesPlugin`、`Schedules`（`app.schedules` 的类型）、`createScheduleTools`、`ScheduleSource`，以及 `nextCronTime`、`parseCron`、`nextRunAfter`、`defaultTimezone`、各 schema（`scheduleRowSchema`、`scheduleTargetSchema`、`scheduleRuleSchema`、`scheduleRuleInputSchema`、`scheduleMissedSchema`、`scheduleStatusSchema`）与工具名常量 |
| 插件 id | `schedules` |
| 来源 id | `schedules` |
| 服务 | `app.schedules`：`create`、`list`、`get`、`update`、`delete`、`tick`、`start`、`dispose` |
| 候选维度 | `tools`；四条候选均声明 `requires: "schedules"` |
| 路由 | `schedule.list`、`schedule.create`、`schedule.update`、`schedule.delete`（`scheduleRoutes`） |
| 应用事件 | `schedule.changed`（`schedule_id`、`action`：`created` / `updated` / `deleted` / `fired`） |
| 库表 | `schedules`（`id`、`payload`，生成列 `enabled`、`next_run_at`、`created_at`，索引 `schedules_next_run`；schema 版本 10 新增，当前 schema 版本为 11） |
| `requires` / `needs` | `needs`：`sessions`、`workspaces`、`agents` |

`install` 创建 `Schedules` 实例并挂到 `app.schedules`，注册来源与路由表，随后调用 `start()` 按存储中最早的下一次触发时刻安排定时器；`uninstall` 调用 `dispose()` 清掉定时器。

## 任务形状

| 字段 | 含义 |
|---|---|
| `id` | 任务 id |
| `target` | 目标，两种：`{ kind: "session", session_id }` 投给已有会话；`{ kind: "new-session", workspace_id, agent_id }` 每次触发新建会话（`agent_id` 为 `null` 时使用工作区的默认助手） |
| `message` | 消息正文，不能为空 |
| `rule` | 规则，三种：`{ kind: "at", at }` 一次性时间戳（毫秒）；`{ kind: "every", every }` 固定间隔（正整数毫秒）；`{ kind: "cron", expr, tz }` 5 段 cron 加 IANA 时区 |
| `missed` | 错过档期策略：`once`（默认）或 `skip` |
| `enabled` | 启用开关；一次性任务触发后置为 `false` |
| `created_by` | 创建它的会话 id；客户端经路由创建时为 `null` |
| `next_run_at` | 下一次触发时刻（毫秒）；没有下一次时为 `null` |
| `last_run_at` | 最近一次触发（或跳过）时刻 |
| `last_status` | 最近一次结果：`ok`、`error`、`skipped`，尚未运行为 `null` |
| `last_error` | 最近一次错误或跳过原因，没有时为 `null` |
| `created_at` / `updated_at` | 创建与最后修改时刻 |

### cron 求下一次时间

- 表达式固定 5 段：`分 时 日 月 周`，字段支持 `*`、列表（`1,15`）、范围（`1-5`）、步长（`*/15`、`9-17/2`、`5/10`）。分钟 `0-59`、小时 `0-23`、日 `1-31`、月 `1-12`、周 `0-7`（`0` 与 `7` 都是周日）。
- 日与周同时受限（都不是 `*`）时按标准 cron 的或语义匹配；只有一个受限时按该字段匹配。
- 时间按给定 IANA 时区换算成 UTC 毫秒；时区缺省取宿主本地（`Intl.DateTimeFormat().resolvedOptions().timeZone`）。非法表达式、未知时区或永无下一次的数量关系在创建与修改时返回 `schedule-invalid-rule`。
- 求值不引入新依赖，使用 `Intl.DateTimeFormat` 做本地时间换算；夏令时春季跳空中不存在的本地时刻被跳过，秋季回拨中重复的本地时刻按时间顺序各触发一次。
- 规则求的是严格晚于给定时刻的下一次；一次性 `at` 必须晚于创建（或修改规则）时刻，否则同样返回 `schedule-invalid-rule`。

### 错过档期

调度轮次（`tick`）发现 `enabled` 且 `next_run_at <= now` 的任务时，宽限期为 5 分钟：

- `missed: "once"`（默认）且超出预定时刻不超过 5 分钟：补跑一次，然后推进到下一次未来档期。
- `missed: "skip"`：任何过期档期都不补跑，推进到下一次未来档期并记 `last_status: "skipped"`、`last_error` 为 `Missed the scheduled time; skipped`。
- 超过 5 分钟宽限期：`skip` 跳过；`once` 也跳过，除非这一轮是系统从挂起恢复后的一轮或宿主启动后的第一轮——这两种情况下 `once` 补跑一次（记一条 info 日志），`skip` 仍跳过。
- 一次性任务的档期被跳过时 `next_run_at` 为 `null` 且 `enabled` 置为 `false`。

## 调度与投递

- 调度在宿主进程内进行（数据根单实例锁保证只有一个宿主）。`start()` 从 store 恢复未完成任务；每次新建、修改、删除任务以及每次调度轮次后重新按最早一条安排定时器。
- 不靠一次性长定时器：定时器每次最多等 60 秒（`SCAN_INTERVAL_MS`），到达时扫一遍到期任务；若最早一条的 `next_run_at` 落在未来 60 秒内，就按它到点的确切剩余毫秒安排一个短定时器（近似精确触发）。定时器调用 `unref`，`dispose()` 与插件卸载/宿主关闭会清掉定时器。
- 系统挂起（睡眠）期间定时器不跑；唤醒后的第一个轮次就能发现过期的任务。每轮比较墙钟（`Date.now`，含挂起时间）与单调时钟（`performance.now`，不含挂起时间）的增量，差值达到 10 秒即认定刚从挂起中恢复（`SUSPEND_MIN_MS`）；`start()` 的第一轮也按同样的补跑规则处理。
- 只要还有启用的定时任务，就在宿主进程里持有防睡眠声明（设置项 `keep_awake`，默认 `true`；设为 `false` 则完全交给系统电源设置）：Linux 起一个以宿主 pid 为看守的 `systemd-inhibit --what=sleep --mode=block` 进程，macOS 起 `caffeinate -i -w <宿主 pid>`，Windows 起 PowerShell 调用 `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)`；三者都只阻止系统空闲睡眠，不阻止显示器关闭/锁屏。启用任务清空或 `dispose()` 时释放。
- 到点先占位：先写入 `last_run_at` 并把 `next_run_at` 推进到下一次未来档期（一次性任务推进为 `null` 并停用），再执行投递；进程若在投递前崩溃，重启后不会重复投这一档。
- 目标为已有会话（`kind: "session"`）：会话记录不存在（已删除）时停用任务（`enabled: false`、`next_run_at: null`），记 `last_status: "error"` 与原因；会话存在则先 `wake` 拿到 agent（没有 agent 时唤醒它），再投递。
- 目标为新建会话（`kind: "new-session"`）：每次触发先在工作区创建新会话（`lineage` 为 `null`），唤醒它并投递；工作区已不存在时同样停用任务并记原因。
- 投递使用 `session.push`：`priority: "high"`，`source: { kind: "system", label: "scheduled task" }`，`idempotency_key` 为 `schedule:<任务 id>:<预定时刻>`。
- 投递失败（唤醒失败、输入闸关闭等）记 `last_status: "error"` 与 `last_error`，不重试；循环任务仍按计划推进到下一次档期。目标已删除导致的停用只在下一档不再触发。
- 每次创建、修改、删除与触发结果都会发出 `schedule.changed` 事件，客户端可据此刷新列表。

## 过程

| 过程 | 入参 | 返回 |
|---|---|---|
| `schedule.list` | 无 | `{ schedules }`：全部任务行 |
| `schedule.create` | `{ target, message, rule, missed?, enabled? }` | `{ schedule }`：`created_by` 记为 `null` |
| `schedule.update` | `{ id, target?, message?, rule?, missed?, enabled? }` | `{ schedule }` |
| `schedule.delete` | `{ id }` | `{ changed }`：该 id 存在并被删除时为 `true` |

- `schedule.create` / `schedule.update` 的目标与规则在写入前校验：目标会话不存在返回 `session-missing`，工作区不存在返回 `workspace-missing`，助手不存在返回 `agent-missing`，消息为空返回 `input-invalid`，规则不合法返回 `schedule-invalid-rule`；`schedule.update` / `schedule.delete` 找不到任务返回 `schedule-missing`。
- 客户端路由不受归属限制：任何客户端都能查看、修改、删除任意任务。
- 规则修改后从当前时刻重新求 `next_run_at`；关闭后再启用时若 `next_run_at` 已过期或为空也会重新求下一次。

## 工具

| 工具 | 作用 | 参数 | 所需域 |
|---|---|---|---|
| `schedule_create` | 创建定时任务 | `message`、`target`（`self` / `new-session`）、`at`、`every`、`cron`、`timezone`、`missed`、`agent_id`（不需要的规则字段传 `null`） | `schedules` |
| `schedule_list` | 列出调用方自己创建的任务 | 无 | `schedules` |
| `schedule_update` | 修改自己创建的任务的内容、规则、启停或目标 | `schedule_id`，以及可选的 `message`、`target`、`agent_id`、`at`、`every`、`cron`、`timezone`、`missed`、`enabled`（`null` 或省略表示保持原值） | `schedules` |
| `schedule_delete` | 删除自己创建的任务 | `schedule_id` | `schedules` |

- 四个工具都声明 `requires: "schedules"`，即要求 `app.schedules` 存在（由本插件提供）；未安装本插件时装配报告记为 `missing-domain`（`schedules`）。
- 一次性调用（`one-shot`）不提供这四个工具；人类会话与子会话可用，见[能力概览与权限](../../host/guide/capabilities.md)。
- `schedule_create` 的 `target` 缺省为 `self`（调用方自己的会话）；`target: "new-session"` 时新会话默认开在调用方所在工作区、使用调用方记录上的助手（`agent_id` 可改，`null` 表示沿用调用方助手）。`cron` 的 `timezone` 为 `null` 时取宿主本地时区。
- 工具必须由会话调用：`ctx.session_id` 缺失时抛出错误（该 agent 不属于任何会话，没有自己的定时任务）。
- 归属限制：工具列表、修改、删除只认可 `created_by === ctx.session_id` 的任务；别人的任务不可见，修改与删除返回 `{"found":false,...}`。创建任务时 `created_by` 记为调用方会话 id。
- 返回值为 JSON：`schedule_create` 为 `{"created":true,"schedule":{...},"hint":"..."}` 或 `{"rejected":"<错误码>","hint":"..."}`；`schedule_list` 为 `{"schedules":[...],"hint":"..."}`；`schedule_update` 为 `{"found":true,"schedule":{...},"hint":"..."}`，找不到或不属于自己为 `{"found":false,"hint":"..."}`，校验失败为 `{"found":true,"rejected":"<错误码>","hint":"..."}`；`schedule_delete` 为 `{"found":true,"deleted":true}` 或 `{"found":false,"hint":"..."}`。工具描述与 `hint` 为固定英文文本。

## 存储与迁移

- `Store` 接口新增 `schedules: SchedulesStore`（`get`、`put`、`list`、`delete`，均返回 `Promise`），`MemoryStore` 与 `SqliteStore` 实现同一形状。
- SQLite schema 版本从 9 升到 10（当前为 11）；迁移 9 → 10 在事务内补建 `schedules` 表与 `schedules_next_run` 索引，不改动旧表，失败时回滚。schema 版本 7、8、9、10 均可就地迁移到 11；版本 6 及以下与未知版本仍归档旧库并新建空库。
- 任务的最近结果直接记在行上的 `last_status` / `last_error` / `last_run_at`，不另设运行历史表。

## 使用与配置

```ts
app.use(new SchedulesPlugin());
```

- 可选插件，`agents-host` 已装配；在 `app.start()` 之前登记。
- `needs` 为 `sessions`、`workspaces`、`agents`；通过 `AppDeps.without` 排除 `sessions` 插件时本插件无法安装。
- 权限维度为 `permissions.tools`，四个工具名均不带前缀。

## 与其他模块的关系

- [会话](../../host/guide/sessions.md)：目标会话的唤醒、收件箱高优先级投递与 `idempotency_key`。
- [平级会话](peer-sessions.md)：同样是有会话归属限制并且在一次性调用中排除的工具。
- [SQLite 存储](sqlite-store.md)：`schedules` 表与 schema 10 迁移。
- [能力概览与权限](../../host/guide/capabilities.md)：域检查、一次性调用排除与权限判定。
- [插件](index.md)：插件接口与内置插件清单。

## 相关链接

- [插件](index.md)
- [工具](../../host/guide/capabilities.md)
- [会话](../../host/guide/sessions.md)
