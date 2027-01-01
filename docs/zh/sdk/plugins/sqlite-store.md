# SQLite 存储（sqlite-store）

`sqlite-store` 插件为宿主提供基于 SQLite 的持久化存储：工作区、会话、消息、素材、通知、定时任务与凭据都保存在 `<数据根>/v2/ai-zen.db` 中（模型目录在 `<数据根>/v2/models.json`）。该插件预装于 `App`，使用 `agents-host` 时无需任何配置；如需在测试或嵌入式场景中改用内存实现，请参阅[内存存储](memory-store.md)。

## 提供内容

| 项 | 内容 |
|---|---|
| 导出 | `SqliteStorePlugin`、`SqliteStore`（包根出口） |
| 插件 id | `sqlite-store` |
| 服务字段 | `app.store`（`Store`） |
| 数据文件 | `<数据根>/v2/ai-zen.db`；WAL 模式下同级另有 `ai-zen.db-wal` 与 `ai-zen.db-shm` |
| 过程日志 | `<数据根>/v2/logs/store.log`，逐行追加打开与版本处置的记录 |
| 执行位置 | 专用 `worker_threads`；主线程不执行任何同步 SQLite 调用 |
| 路由、设置项 | 无 |

`install` 是异步的，以 `await SqliteStore.open(app.paths.databaseFile, app.log, app.translator.t)` 打开数据库并挂到 `app.store`（打开、迁移与归档在 worker 内完成，`open` 返回后填好 `archivedDatabase`）；向 `SqliteStorePlugin` 构造时传入实例（`new SqliteStorePlugin(store)`）则直接使用该实例。`SqliteStore` 的构造函数不公开，打开库一律用静态的 `SqliteStore.open(file, log?, t?)`。

`Store` 接口的全部方法都返回 `Promise`，包括各子存储的读写、`batch(work)` 与 `close()`；`SqliteStore` 把每条操作按顺序发给 worker 并在主线程等待回执。`DatabaseSync` 只出现在 worker 里，主线程只保留异步门面。打包后的宿主在入口脚本旁带一份 `worker.js`（`agents-host` 的 `dist/worker.js`；桌面端把它与 `host.mjs` 放在同一目录），`new URL("./worker.js", import.meta.url)` 据此找到 worker。

`Store` 保存以下记录，由各域插件通过 `app.store` 的对应子存储读写：工作区、会话、会话工具、会话消息、会话收件箱、通知、定时任务、素材与素材文件映射、访问令牌凭据。模型目录不在库表中，由 `models` 插件读写成 `models.json`。会话消息另建 FTS5 全文索引（`trigram` 分词），供 `search.messages` 使用（`within` 支持 `session_id`、`session_ids` 与 `workspace_id`）。`SessionMessagesStore.window` 按 `seq` 区间读取一条消息及其前后上下文，供 `read_session_content` 使用。

`batch(work)` 把异步回调包在一个事务中，且不支持嵌套：嵌套调用抛出 `batch does not nest: an inner rollback would also undo the outer transaction`。门面用一把互斥锁串行化所有 store 操作：batch 持有锁，先发 `batch.begin`，并用 `AsyncLocalStorage` 标记「当前异步上下文在 batch 里」——回调内的 store 调用直接发往 worker（不再抢锁），batch 外的调用按顺序在锁队尾等待；回调正常返回则发 `batch.commit`，抛错则发 `batch.rollback` 并把原错误抛回调用方。

## 使用与配置

- 预装：`builtinPlugins()` 包含 `new SqliteStorePlugin()`，`App` 构造时自动登记，`app.start()` 时安装；`agents-host` 装配的即该实例。
- 无 `requires` 与 `needs`；声明 `needs: ["store"]` 的插件要求存储服务先就绪。
- 替换为内存实现：用 `AppDeps.without` 排除本插件，再 `app.use(new MemoryStorePlugin())`。若没有任何插件提供 `store` 服务，`app.start()` 会因缺少服务而失败。示例见[内存存储](memory-store.md)。
- 数据库路径取自 `paths.databaseFile`；数据根由 `resolveDataRoot()` 按 `AI_ZEN_DIR` → `~/.ai-zen` 的顺序确定，`pathsFor(dir)` 生成其下的路径，见[运行环境](../../host/reference.md)。

## 打开时的版本处置

打开数据库时依次核对两项版本，处置过程追加写入 `logs/store.log`：

| 检查项 | 位置 | 当前版本 | 与当前版本不同时 |
|---|---|---|---|
| 数据格式版本 | `PRAGMA user_version` | `2`（`DATA_GENERATION`） | 既不为 `0` 也不为 `2` 时拒绝打开：不归档、不重建，`install` 抛出错误 |
| 结构版本 | `meta` 表的 `schema_version` | `11` | 读不到时拒绝打开，文件保持原样；版本 `7`、`8`、`9` 或 `10` 在原库上迁移到 `11`；其他版本归档旧库并新建空库 |

- 文件不存在或为 0 字节：按当前结构直接创建，写入 `PRAGMA user_version` 与 `meta.schema_version`。
- 迁移进行期间数据库旁写有标记文件 `ai-zen.db.migrating`（内容为 `{ pid, from, to }`），迁移结束即删除，供等待宿主就绪的 `ensureHost` 报出 `migrating` 阶段并在迁移期间顺延等待（见[参考](../reference.md)）。
- 版本 `7`、`8`、`9` 或 `10` 的库在原库上迁移（事务内完成）：`7 → 8` 重建各表，列名与 payload 键改为 snake_case（消息内容段的 `assetId` / `mimeType` 一并改名）；`8 → 9` 把会话 `ext.handoff.auto_handoff` 的布尔值并为三态 `off` / `on` / `smart`：停留在旧缺省值的会话取 `smart`，创建后改过的照旧映射为 `on` / `off`，存档会话取 `off`；`9 → 10` 补建 `schedules` 表与 `schedules_next_run` 索引，不改动旧表；`10 → 11` 补建会话、消息与收件箱的查询索引（`sessions_workspace`、`session_messages_session_seq`、`session_inbox_session_seq`），不改动数据。迁移失败时回滚，再按下一项归档旧库并新建空库。
- 版本既不是 11 也不可迁移：旧库连同 `-wal` / `-shm` 一起改名为 `ai-zen.db.bak-<时间戳>`（重名时依次追加 `-1`、`-2`），随后新建空库；旧历史不会迁移。归档路径记录在 `SqliteStore.archivedDatabase`（`{ file, archived }`）中，`app.start()` 在已安装 `notice` 插件时推送一条 `database-archived` 告警通知，同时输出 `log.warn` 告警。
- 打开时执行 `PRAGMA foreign_keys = ON`、`PRAGMA journal_mode = WAL` 与 `PRAGMA synchronous = NORMAL`（WAL 下按提交写入而不逐次 fsync）；
- 查询索引：`sessions(workspace_id)`、`session_messages(session_id, seq)`、`session_inbox(session_id, seq)`、`schedules(next_run_at)`、`notices(created_at, id)` / `notices(session_id, created_at, id)`、`workspaces(cwd)`、`assets(sha256)`、`credentials(digest)`。

拒绝打开时的错误文案：

- 数据格式版本不符：`The database in "{file}" is not this version's: its user_version is {found} while this version wants {wanted}. Move that file away (or set user_version back to {wanted}) and try again — this version will neither read it nor replace it automatically.`
- 结构版本读不到：`Could not read the schema version of "{file}": {why}. The file is left untouched (neither archived nor replaced with an empty database) — confirm where it came from before deciding what to do with it.`

结构版本不同时的告警文案：

`Cannot use "{file}": database schema version {version} is not {wanted}; archived as "{archived}" and created an empty one`

`database-archived` 通知的文案：

`The database format was upgraded: the old database in "{file}" was archived to "{archived}", and the new database is empty (the old history was not migrated)`

## 卸载

`uninstall(app)` 是异步的，调用 `await app.store.close()` 等待在途操作完成、在 worker 里关闭数据库连接并结束 worker，不删除 `ai-zen.db`、`-wal` / `-shm`、归档文件与 `logs/store.log`。`app.stop()` 与 `app.unuse("sqlite-store")` 都会执行该步骤，数据在下次打开时继续可用。

内置插件中没有通过 `requires` 依赖本插件的项，因此 `app.unuse("sqlite-store")` 不会被拒绝；插件对存储服务的依赖写在 `needs` 中，而 `needs` 只在安装时检查。

## 相关链接

- [插件](index.md)：插件接口、装配顺序与内置插件清单
- [内存存储](memory-store.md)：替换预装存储的内存实现
- [文件字节存储](file-blobs.md)：与数据库配套的字节存储
- [运行环境](../../host/reference.md)：数据根目录的文件布局
- [SDK](../reference.md)：`AppDeps`、`pathsFor` 与 `without`
- [会话](../../host/guide/sessions.md)：会话、消息与收件箱记录
- [模型目录](../../host/guide/settings.md)：端点、文本模型与图片模型（`models.json`）
