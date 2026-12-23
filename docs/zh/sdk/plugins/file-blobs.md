# 文件字节存储（file-blobs）

`file-blobs` 插件提供 `app.blobs`：把附件等二进制内容按内容摘要存为 `<数据根>/v2/assets/` 下的独立文件。它预装于 `App`；如需在测试中改用内存实现，请参阅[内存字节存储](memory-blobs.md)。

## 提供内容

| 项 | 内容 |
|---|---|
| 导出 | `FileBlobsPlugin`、`FileBlobs`（包根出口） |
| 插件 id | `file-blobs` |
| 服务字段 | `app.blobs`（`Blobs`：`has` / `get` / `put` / `delete` / `pathOf`） |
| 数据位置 | `<数据根>/v2/assets/<id>`，每个 id 对应一个文件 |
| 路由、设置项 | 无 |

`install` 中挂载 `new FileBlobs(app.paths.blobDir)`。

## 使用与配置

- 预装：`builtinPlugins()` 包含 `new FileBlobsPlugin()`，`App` 构造时自动登记，`app.start()` 时安装。
- 无 `requires` 与 `needs`。素材插件（`asset`）通过 `app.blobs` 存取素材字节，字节按内容的 SHA-256 摘要命名；素材行中保存同一摘要。
- `id` 是内容摘要，不是路径：`pathOf(id)` 仅接受匹配 `^[A-Za-z0-9_-]+$` 的 id，其他取值抛出 `cannot read the bytes of "<id>": this key is a content digest, not a path`。`has` / `get` / `put` / `delete` 都先经该检查，因此不能用它访问 `assets/` 之外的文件。
- `put(id, bytes)` 在需要时创建 `assets/` 目录，并覆盖同名文件；`get(id)` 在文件不存在时返回 `undefined`，`has(id)` 返回 `false`，`delete(id)` 删除不存在的文件时不报错。
- 替换为内存实现：以 `without: ["file-blobs"]` 排除本插件，再 `app.use(new MemoryBlobsPlugin())`。若没有任何插件提供 `blobs` 服务，读写素材字节的调用会因 `app.blobs` 为 `undefined` 而失败。

## 卸载

插件未定义 `uninstall`：`app.stop()` 与 `app.unuse("file-blobs")` 只移除 `app.blobs` 字段，不删除 `assets/` 中的文件。字节文件由素材记录引用，删除会话时不再被任何会话引用的素材连同字节文件一并删除（`session.delete`）。如需彻底清空字节内容，请在宿主停止后自行删除该目录。

## 相关链接

- [插件](index.md)：插件接口与装配顺序
- [内存字节存储](memory-blobs.md)：替换本插件的内存实现
- [SQLite 存储](sqlite-store.md)：保存素材记录与摘要的数据库
- [运行环境](../../host/reference.md)：数据根目录与 `assets/`
- [SDK](../reference.md)：`AppDeps` 与 `without`
