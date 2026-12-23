# 素材插件（asset）

`asset` 插件提供 `app.assets`（素材服务）与 `app.images`（图片模型视图），并挂出 `asset.get`、`asset.upload` 与 `asset.list`。它预装于 `App`：图片输入、`view_image` 与 `generate_image` 所依赖的素材去向都由它决定。

## 提供内容

| 项 | 内容 |
|---|---|
| 导出 | 包根导出 `AssetPlugin`、`Assets`、`assetIdsOf`、`assetRoutes`、`assetRowSchema` 与类型 `AssetRow`；插件目录内另导出 `Images` 与类型 `AssetDeps`、`ImageDeps`，`records.ts` 中定义了 `imageSectionOf` |
| 插件 id | `asset` |
| 服务字段 | `app.assets`（`Assets`）；`app.images`（`Images`） |
| 路由 | `asset.get`、`asset.upload`、`asset.list`（`assetRoutes`） |
| 库表 | `assets`（`id`、`payload`，生成列 `sha256`、`createdAt`，`sha256` 唯一索引）、`asset_files`（`assetId`、`endpointId`、`fileId` 联合主键） |
| 字节 | 经 `app.blobs` 存取；使用 `file-blobs` 时位于 `<数据根>/v2/assets/<sha256>` |
| 设置项 | 不登记字段；`Images.pick` 读取 `defaultImageModel` |

`install` 创建 `Assets` 与 `Images`，分别挂到 `app.assets` 与 `app.images`，并把 `assetRoutes` 加入 `app.routes`。

`app.images` 不属于 `ServiceMap`，因此 `app.hasService("images")` 不反映它是否存在：能力装配中的 `images` 域按「`app.images` 存在且配置中有图片模型」判定，见[能力](../../host/guide/capabilities.md)。

## 素材记录与字节

| 字段 | 含义 |
|---|---|
| `id` | 素材 id |
| `sha256` | 字节内容的 SHA-256 摘要，在 `assets` 表中唯一 |
| `mime` | 图片类型 |
| `name` | 可选文件名 |
| `size` | 字节数 |
| `createdAt` | 毫秒时间戳 |
| `width` / `height` | 可选，从图片内容读取 |

- 同一份字节只产生一条记录：摘要已存在时直接复用既有行，`mime` 与 `name` 沿用第一次的记录，不更新。
- 字节以摘要为键写入 `app.blobs`；读取时记录与字节分开核对，缺失分别返回 `asset-missing` 与 `asset-bytes-missing`。
- 单张图片上限为 4194304 字节（`MAX_ASSET_BYTES`，即 4MB），超出时返回 `asset-too-large`，不截断。
- 每个端点成功上传得到的 `file_id` 记录在 `asset_files` 中，供后续请求按端点引用。

## 过程

| 过程 | 入参 | 返回 |
|---|---|---|
| `asset.get` | `{ assetId }` | `{ mime, base64 }`；记录缺失返回 `asset-missing`，字节缺失返回 `asset-bytes-missing` |
| `asset.upload` | `{ name?, mime, base64, sessionId? }` | `{ asset }`；超出上限返回 `asset-too-large` |
| `asset.list` | `{ sessionId }` | `{ assets }`：该会话消息中引用的图片素材，按 `createdAt` 与 `id` 升序 |

`sessionId` 只用于确定上传端点：会话在运行时按其模型端点，会话只有记录时按该记录解析模型；无法解析或会话 id 不存在时，素材照常落库，只是不尝试上传到端点。`asset.list` 不校验会话是否存在，会话未引用任何图片时返回空列表；素材从历史消息与运行中会话的当前消息中的图片段收集。

## 端点 Files API

上传在落库之后进行：

- 端点未声明 `capabilities.filesApi`，或上传时无法确定端点：不上传，出网时以 base64 内联。
- 端点声明了 `capabilities.filesApi`：向 `<baseUrl>/files` 提交表单（字段 `purpose=user_data` 与 `file`），从响应中取 `id` 写入 `asset_files`。
- 上传失败不影响素材可用性，仅记录告警：`无法将素材「{id}」上传到「{url}/files」：{why}`。
- 同一素材与同一端点只上传一次：`asset_files` 已有记录时跳过。

## 与模型内容和内置工具的关系

- 出网改写：会话装配时向 agent 挂接 `assetTransportHooks`，在 `innerLoopStart` 阶段改写请求中的图片段——该端点已有 `file_id` 时为 `{ type: "file", file_id }`，否则为 `data:` URL。素材记录缺失、字节缺失或模型不接受图片输入时，该段改写为一段说明文字，请求仍然发出。
- `view_image`：把本地图片存为素材并以图片段返回；`generate_image`：把生成的图片存为素材后以图片段返回。两者都以 `assets` 为域，依赖本插件的服务，见[工具](../../host/guide/capabilities.md)。
- 会话删除：`session.delete` 回收不再被任何会话引用的素材，记录、`asset_files` 与字节文件一并删除，回收数量即该过程的 `assets` 字段。

## 卸载

插件未定义 `uninstall`：`app.unuse("asset")` 与 `app.stop()` 移除 `asset.*` 路由与 `app.assets`、`app.images` 字段，已写入的记录与字节文件保持不变。未安装时 `assets` 域不成立，要求该域的工具（`view_image`、`generate_image`）在装配时按 `missing-domain` 剔除，会话侧的图片改写也不再挂接。

## 相关链接

- [插件](index.md)：插件接口与装配顺序
- [文件字节存储](file-blobs.md)：素材字节的存放位置
- [SQLite 存储](sqlite-store.md)：`assets` 与 `asset_files` 表
- [工具](../../host/guide/capabilities.md)：`view_image` 与 `generate_image`
- [设置](../../host/guide/settings.md)：`defaultImageModel`
- [会话](../../host/guide/sessions.md)：消息中的图片段与 `session.delete`
