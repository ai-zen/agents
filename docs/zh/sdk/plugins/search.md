# 搜索插件（search）

`search` 插件提供 `app.search`：在消息正文与会话名称上做全文检索，挂出 `search.messages` 与 `search.sessions`，并注册来源 `session-search`，向模型提供 `find_session_content` 与 `read_session_content` 两个检索工具。它预装于 `App`；检索由存储层完成，本插件负责入参整理、结果整形与工具封装。

## 提供内容

| 项 | 内容 |
|---|---|
| 导出 | 包根导出 `SearchPlugin`、`Search`、`searchRoutes`、`searchHitSchema`、`FIND_SESSION_CONTENT_TOOL`、`READ_SESSION_CONTENT_TOOL`、`createSessionSearchTools`、`SessionSearchSource` 与类型 `MessageSearchScope`、`SearchHit`、`SessionSearchDeps`；插件目录内另导出 `MessageSearchOptions`、`SessionSearchOptions`、`SearchDeps` 与 `search/text.ts` 中的匹配与摘要函数 |
| 插件 id | `search` |
| 服务字段 | `app.search`（`Search`） |
| 来源 id | `session-search`（候选维度 `tools`，所需域 `sessions`） |
| 工具 | `find_session_content`、`read_session_content` |
| 路由 | `search.messages`、`search.sessions`（`searchRoutes`） |
| 索引 | 消息检索使用存储层的全文索引（`sqlite-store` 下为 FTS5 虚表 `session_messages_fts`，`trigram` 分词） |
| 设置项 | 不登记字段 |

`install` 创建 `Search` 实例，挂到 `app.search`，注册 `session-search` 来源，并把 `searchRoutes` 加入 `app.routes`。

## 过程

`search.messages`

```
{ keyword, within?: { session_id } | { session_ids } | { workspace_id }, limit }  →  { messages: SearchHit[] }
```

`search.sessions`

```
{ keyword, workspace_id?, limit }  →  { sessions: SessionWireRow[] }
```

`limit` 必填，须为正整数；这些过程都没有分页参数。`within` 的三种范围都原样递给存储：`session_ids` 为空数组时直接返回空结果。

## 模型工具

两个工具都只对属于某个会话的 agent 提供（`ctx.session_id` 必须指向存在且属于某个工作区的会话），且都列在一次调用（`one-shot`）的排除名单里。调用者所在会话决定工作区与交接链：`scope: "workspace"` 覆盖该工作区的全部会话（含归档会话）；`scope: "lineage"` 覆盖当前会话与沿 `handoff_from` 往回的存档会话。

`find_session_content`

```
{ query, session_id?, scope?: "workspace" | "lineage", limit? }  →  { hits, truncated? }
```

- `scope` 缺省为 `"workspace"`；`limit` 缺省 8、最大 20；`query` 去掉首尾空白后为空、或参数类型不对时返回说明文字。
- 给了 `session_id` 时它必须落在所选范围内（同工作区，或在交接链内），否则返回 `{"rejected":"out-of-scope","hint":...}`；会话不存在时为 `session-missing`。
- 每条命中为 `{ session_id, session_name, message_id, role, created_at, archived, snippet }`：`archived` 由会话行的 `archived_at != null` 判定，`snippet` 与过程结果同一份片段规则；不返回整条消息。命中数超过 `limit` 时结果带上 `truncated: true`。
- 隐藏消息不参与检索。

`read_session_content`

```
{ session_id, message_id, before?, after? }  →  { session_id, session_name, message, before, after }
```

- `before` / `after` 缺省 2、最大 10，取该会话按写入顺序前后各若干条；`message` 与上下文条目都是 `{ id, role, created_at, content }`，正文按存储原样返回（内容块数组不展开）。
- 隐藏消息可以按 `session_id` + `message_id` 读回。
- 目标会话须在当前工作区，或在当前会话的交接链内，否则返回 `{"rejected":"out-of-scope","hint":...}`；会话不存在为 `session-missing`，该会话没有这条消息为 `message-missing`。
- 两个工具的结果整体超过 `max_tool_output` 时，按 `guardOutput` 的惯例把完整结果写入临时目录并向模型返回带 `head` / `tail` 预览的 `outputTooLarge` 说明。

范围边界：不提供跨工作区的检索范围；检索与读回都只覆盖同工作区或本会话的交接链。

## 命中行

`SearchHit` 的字段：

| 字段 | 含义 |
|---|---|
| `message_id` | 命中的消息 id |
| `session_id` | 该消息所属会话 |
| `session_name` | 该会话的名称 |
| `snippet` | 摘要片段，最长 160 个字符（`SNIPPET_LENGTH`）；命中位置之前的 40 个字符（`SNIPPET_LEAD`）一并保留 |
| `message` | 命中的消息本身 |

`search.sessions` 交回的是会话行，并经 `sessions.wireRowOf` 折叠行扩展：其他插件为会话认领的字段（例如交接的 `auto_handoff` 与阈值）会出现在结果中。

## 检索规则

- 关键词先去除首尾空白；为空（含全为空白）时不查询，直接返回空结果。
- 消息检索的文本取自消息的文本段：字符串正文原样取用，内容块数组只取 `type: "text"` 的段落，空白归一后作为检索文本，由存储在写入消息时一并生成。
- 关键词长度为 3 个字符及以上时使用全文索引匹配，不足 3 个字符时退化为子串匹配（SQLite 存储下为 `LIKE`，`%`、`_`、`\` 会被转义）。因此更短的关键词仍可命中，只是走表扫描。
- 隐藏的消息（`hidden` 为真）不参与消息检索。
- 消息结果按消息的 `created_at` 倒序、同一会话内按写入顺序倒序排列；会话结果只按会话的 `name` 匹配，并按 `pinned`、`created_at` 倒序排列。
- `within` 给了 `session_ids` 时只在列出的会话里检索；归档会话与普通会话一样参与检索。
- 只有仍存在会话记录的消息会被返回：检索在消息与 `sessions` 之间做连接。

## 与其他模块的关系

- 服务依赖：`app.store`（`SearchDeps` 只取存储）；工具额外读取 `app.sessions`、`app.search`、`app.settings` 与 `app.translator`（`SessionSearchDeps`）。`sqlite-store` 与 `memory-store` 都实现了同一份检索接口，语义一致。
- 交接：[交接（handoff）](handoff.md) 在换手时写入会话行的 `handoff_from` 与 `archived_at`；`lineage` 范围沿 `handoff_from` 链收集存档会话。
- 会话与消息：检索对象是会话插件写入的 `sessions` 与 `session_messages` 表；会话的创建、重命名与删除决定了能否被搜到，见[会话](../../host/guide/sessions.md)。
- 行结构：`search.sessions` 交回的与会话列表相同的会话行结构（`SessionWireRow`），见[会话](../../host/guide/sessions.md)。

## 卸载

插件未定义 `uninstall`：`app.unuse("search")` 与 `app.stop()` 移除 `search.*` 路由、`app.search` 字段与 `session-search` 来源，两个工具随来源一起从后续装配中消失，索引与数据不变。未安装时这些路由不在路由表中，调用返回 `procedure-missing`。

## 相关链接

- [插件](index.md)：插件接口与装配顺序
- [会话](../../host/guide/sessions.md)：会话行结构与消息记录
- [SQLite 存储](sqlite-store.md)：`session_messages_fts` 索引与 `searchText`
- [内存存储](memory-store.md)：同一检索接口的内存实现
