# 通知插件（notice）

`notice` 插件提供 `app.notices`：保存宿主与各插件发出的通知，并按会话取用或清除；同时挂出 `notice.list`、`notice.clear` 与 `notice.delete`。它预装于 `App`；通知既保存在数据库中，也推送给订阅了会话更新流的客户端。

## 提供内容

| 项 | 内容 |
|---|---|
| 导出 | 包根导出 `NoticePlugin`、`Notices`、`noticeRoutes`、`noticeRowSchema` 与类型 `NewNotice`、`NoticeLevel`、`NoticeRow`；插件目录内另导出类型 `NoticeDeps` |
| 插件 id | `notice` |
| 服务字段 | `app.notices`（`Notices`） |
| 路由 | `notice.list`、`notice.clear`、`notice.delete`（`noticeRoutes`） |
| 事件 | `notice.changed`、`notice.cleared` |
| 库表 | `notices`（`id`、`payload`，生成列 `session_id`、`created_at`，索引 `notices_order` 与 `notices_session`） |
| 设置项 | 不登记字段 |

`install` 创建 `Notices` 实例，挂到 `app.notices`，并把 `noticeRoutes` 加入 `app.routes`。

## 通知记录

| 字段 | 含义 |
|---|---|
| `id` | 通知 id |
| `level` | `info` / `success` / `warning` / `error` |
| `code` | 代码，由写入方决定（如 `config-recovered`、`database-archived`） |
| `session_id` | 可选，所属会话 |
| `message` | 文案，由写入方给出，本插件不翻译 |
| `duration_ms` | 耗时（毫秒），无耗时时为 `null` |
| `created_at` | 毫秒时间戳 |

## 服务方法

| 方法 | 作用 |
|---|---|
| `push(input)` | 写入一条通知并返回该记录；带 `session_id` 且该会话正在运行时，同时发出 `_notice` 会话更新 |
| `list(session_id?)` | 不带参数时列出全部通知，带参数时列出该会话的通知；均按 `created_at` 倒序、`id` 排序 |
| `clear(session_id?)` | 不带参数时清空全部通知，带参数时清除该会话的通知；返回被清除的条数 |
| `clearOne(id)` | 删除一条通知并返回它；不存在时返回 `undefined` |

`push` 之后发出事件 `notice.changed`（`noticeId`、`level`、`code`、`session_id`）；`clear` 发出 `notice.cleared`（`session_id`），`clearOne` 发出的 `notice.cleared` 另带 `noticeId`。没有所属会话时 `session_id` 为 `null`。

## 过程

| 过程 | 入参 | 返回 |
|---|---|---|
| `notice.list` | `{ session_id? }` | `{ notices }` |
| `notice.clear` | `{ session_id? }` | `{ cleared }`：被清除的通知条数 |
| `notice.delete` | `{ noticeId }` | `{ changed }`：该 id 存在并被删除时为 `true` |

## 通知的来源

- 启动通知由 `app.start()` 在插件安装完成之后推送：配置文件无法读取并已归档时推 `config-recovered`，数据库结构版本不同并已归档时推 `database-archived`，两者均为 `warning`，且需要 `notices` 服务存在。
- 崩溃转储（`crash-dump`）、防护线拦截（`guard-blocked`）、交接文档与交接的取消或失败（`handoff-document`、`handoff-cancelled`、`handoff-failed`）以及助手定义重载（`agent-reloaded`）由相应插件经 `push` 写入。
- 删除会话时该会话的通知随之删除（由会话插件在删除流程中完成）。

## 文案与语言

通知的 `message` 在写入时已按调用方的译文写入记录，读取时原样返回，不随语言切换。需要按语言显示时，由写入方经 `app.translator` 写出文案；会话上下文的语言见[插件文案](i18n.md)。

## 卸载

插件未定义 `uninstall`：`app.unuse("notice")` 与 `app.stop()` 移除 `notice.*` 路由与 `app.notices` 字段，已保存的通知仍在数据库中。未安装时 `app.start()` 跳过启动通知，其他插件推送通知会因 `app.notices` 为 `undefined` 而失败。

## 相关链接

- [插件](index.md)：插件接口与装配顺序
- [会话](../../host/guide/sessions.md)：`_notice` 更新与会话删除
- [SQLite 存储](sqlite-store.md)：`notices` 表与归档后的启动通知
- [插件文案](i18n.md)：通知文案的译文登记
- [运行环境](../../host/reference.md)：`logs/` 下的崩溃转储与日志
