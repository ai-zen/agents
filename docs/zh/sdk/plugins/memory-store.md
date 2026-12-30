# 内存存储（memory-store）

`memory-store` 插件把 `app.store` 换成完全驻留内存的实现：不读写磁盘，进程退出后数据即丢失。它用于测试与临时嵌入；正常使用请保留预装的 [SQLite 存储](sqlite-store.md)。

## 提供内容

| 项 | 内容 |
|---|---|
| 导出 | `MemoryStorePlugin`、`MemoryStore`（包根出口） |
| 插件 id | `memory-store` |
| 服务字段 | `app.store`（`Store`） |
| 数据文件、路由、设置项 | 无 |

`install` 中挂载 `new MemoryStore()`；构造时传入实例（`new MemoryStorePlugin(store)`）则直接使用该实例。

## 使用与配置

本插件不在 `builtinPlugins()` 中，`agents-host` 也不装配它。替换预装的 `sqlite-store` 时，先用 `AppDeps.without` 排除该预装插件，再登记本插件：

```ts
import { App, MemoryBlobsPlugin, MemoryStorePlugin, pathsFor } from "@ai-zen/agents-sdk";

const app = new App({
  paths: pathsFor("./demo-data"),
  without: ["sqlite-store", "file-blobs"],
});
app.use(new MemoryStorePlugin());
app.use(new MemoryBlobsPlugin());
```

- 无 `requires` 与 `needs`；可满足声明 `needs: ["store"]` 的插件。
- 登记顺序不影响装配：先登记的插件若缺少服务会被暂缓，其他插件装好后重试，见[插件](index.md)。
- 只需替换存储时，`without` 写 `"sqlite-store"` 即可；字节存储可保留[文件字节存储](file-blobs.md)。

## 与 SQLite 存储的行为差异

- 记录保存在进程内存中：工作区、会话、会话工具、消息、收件箱、通知、定时任务、素材与素材文件映射、凭据；模型目录不属于存储，位于 `models.json`；重启后为空。
- `archivedDatabase` 恒为 `undefined`：不产生归档，也不会推送 `database-archived` 通知。
- 全部子存储方法、`batch(work)` 与 `close()` 都是异步的，与 `Store` 接口一致（全部返回 `Promise`）。
- `batch(work)` 直接执行并等待异步回调：不建立事务，回调抛错时已写入的记录保留。
- `close()` 清空上述全部记录，而不是关闭某个文件句柄。
- 全文搜索在内存中比较字符串：`search.messages` 的匹配规则与 SQLite 存储一致（关键词达到 3 个字符时不区分大小写，不足 3 个字符时只折叠 ASCII 大小写），`search.sessions` 对会话名做 ASCII 大小写不敏感匹配；`within` 的 `session_ids` 范围与 `SessionMessagesStore.window` 的窗口语义也与 SQLite 存储一致。
- 同一工作目录已登记另一个工作区时，`workspaces.put` 抛出 `a workspace row already exists for this directory: <cwd>`；同一 id 的更新不受此限制。

## 卸载

插件未定义 `uninstall`：`app.unuse("memory-store")` 与 `app.stop()` 只移除 `app.store` 字段，不调用 `close()`，该实例上的记录仍留在内存中，直至进程退出或实例被释放。

## 相关链接

- [插件](index.md)：插件接口与装配顺序
- [SQLite 存储](sqlite-store.md)：预装的持久化存储
- [内存字节存储](memory-blobs.md)：字节内容的对应内存实现
- [SDK](../reference.md)：嵌入式装配与 `without`
