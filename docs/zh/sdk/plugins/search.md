# 搜索插件（search）

`search` 插件提供 `app.search`：在消息正文与会话名称上做全文检索，并挂出 `search.messages` 与 `search.sessions`。它预装于 `App`；检索由存储层完成，本插件只负责入参整理与结果整形。

## 提供内容

| 项 | 内容 |
|---|---|
| 导出 | 包根导出 `SearchPlugin`、`Search`、`searchRoutes`、`searchHitSchema` 与类型 `MessageSearchScope`、`SearchHit`；插件目录内另导出 `MessageSearchOptions`、`SessionSearchOptions`、`SearchDeps` 与 `search/text.ts` 中的匹配与摘要函数 |
| 插件 id | `search` |
| 服务字段 | `app.search`（`Search`） |
| 路由 | `search.messages`、`search.sessions`（`searchRoutes`） |
| 索引 | 消息检索使用存储层的全文索引（`sqlite-store` 下为 FTS5 虚表 `session_messages_fts`，`trigram` 分词） |
| 设置项 | 不登记字段 |

`install` 创建 `Search` 实例，挂到 `app.search`，并把 `searchRoutes` 加入 `app.routes`。

## 过程

`search.messages`

```
{ keyword, within?: { sessionId } | { workspaceId }, limit }  →  { messages: SearchHit[] }
```

`search.sessions`

```
{ keyword, workspaceId?, limit }  →  { sessions: SessionWireRow[] }
```

`limit` 必填，须为正整数；这些过程都没有分页参数。

## 命中行

`SearchHit` 的字段：

| 字段 | 含义 |
|---|---|
| `messageId` | 命中的消息 id |
| `sessionId` | 该消息所属会话 |
| `sessionName` | 该会话的名称 |
| `snippet` | 摘要片段，最长 160 个字符（`SNIPPET_LENGTH`）；命中位置之前的 40 个字符（`SNIPPET_LEAD`）一并保留 |
| `message` | 命中的消息本身 |

`search.sessions` 交回的是会话行，并经 `sessions.wireRowOf` 折叠行扩展：其他插件为会话认领的字段（例如交接的 `autoHandoff` 与阈值）会出现在结果中。

## 检索规则

- 关键词先去除首尾空白；为空（含全为空白）时不查询，直接返回空结果。
- 消息检索的文本取自消息的文本段：字符串正文原样取用，内容块数组只取 `type: "text"` 的段落，空白归一后作为检索文本，由存储在写入消息时一并生成。
- 关键词长度为 3 个字符及以上时使用全文索引匹配，不足 3 个字符时退化为子串匹配（SQLite 存储下为 `LIKE`，`%`、`_`、`\` 会被转义）。因此更短的关键词仍可命中，只是走表扫描。
- 隐藏的消息（`hidden` 为真）不参与消息检索。
- 消息结果按消息的 `createdAt` 倒序、同一会话内按写入顺序倒序排列；会话结果只按会话的 `name` 匹配，并按 `pinned`、`createdAt` 倒序排列。
- 只有仍存在会话记录的消息会被返回：检索在消息与 `sessions` 之间做连接。

## 与其他模块的关系

- 服务依赖：`app.store`（`SearchDeps` 只取存储）。`sqlite-store` 与 `memory-store` 都实现了同一份检索接口，语义一致。
- 会话与消息：检索对象是会话插件写入的 `sessions` 与 `session_messages` 表；会话的创建、重命名与删除决定了能否被搜到，见[会话](../../host/guide/sessions.md)。
- 行结构：`search.sessions` 交回的与会话列表相同的会话行结构（`SessionWireRow`），见[会话](../../host/guide/sessions.md)。

## 卸载

插件未定义 `uninstall`：`app.unuse("search")` 与 `app.stop()` 移除 `search.*` 路由与 `app.search` 字段，索引与数据不变。未安装时这些路由不在路由表中，调用返回 `procedure-missing`。

## 相关链接

- [插件](index.md)：插件接口与装配顺序
- [会话](../../host/guide/sessions.md)：会话行结构与消息记录
- [SQLite 存储](sqlite-store.md)：`session_messages_fts` 索引与 `searchText`
- [内存存储](memory-store.md)：同一检索接口的内存实现
