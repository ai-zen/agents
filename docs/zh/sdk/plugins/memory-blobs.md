# 内存字节存储（memory-blobs）

`memory-blobs` 插件把 `app.blobs` 换成内存实现：字节内容保存在进程内，不写入 `<数据根>/v2/assets/`。它用于测试与临时嵌入；正常使用请保留预装的[文件字节存储](file-blobs.md)。

## 提供内容

| 项 | 内容 |
|---|---|
| 导出 | `MemoryBlobsPlugin`、`MemoryBlobs`（包根出口） |
| 插件 id | `memory-blobs` |
| 服务字段 | `app.blobs`（`Blobs`：`has` / `get` / `put` / `delete` / `pathOf`） |
| 数据文件、路由、设置项 | 无 |

`install` 中挂载 `new MemoryBlobs()`；构造时传入实例（`new MemoryBlobsPlugin(blobs)`）则直接使用该实例。

## 使用与配置

本插件不在 `builtinPlugins()` 中，`agents-host` 也不装配它。替换预装的 `file-blobs` 时，先用 `AppDeps.without` 排除该预装插件，再登记本插件，示例见[内存存储](memory-store.md)。

- 无 `requires` 与 `needs`；对存储无要求，可单独用于不需要持久化的场景。
- `has` / `get` / `put` / `delete` 直接操作内存中的映射；`put(id, bytes)` 保存传入字节的引用，不复制内容，`delete(id)` 删除不存在的 id 不报错。
- `pathOf(id)` 恒返回 `undefined`：字节没有磁盘路径，需要文件路径的调用方无法使用。
- 与 `FileBlobs` 不同，`id` 不经过摘要格式校验，任意字符串都可以作为键。

## 卸载

插件未定义 `uninstall`：`app.unuse("memory-blobs")` 与 `app.stop()` 只移除 `app.blobs` 字段，已写入的字节留在该实例中，直至进程退出或实例被释放。

## 相关链接

- [插件](index.md)：插件接口与装配顺序
- [文件字节存储](file-blobs.md)：预装的磁盘字节存储
- [内存存储](memory-store.md)：数据库部分的对应内存实现
- [SDK](../reference.md)：嵌入式装配与 `without`
