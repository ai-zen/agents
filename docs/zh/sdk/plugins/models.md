# 模型目录插件（models）

`models` 插件提供 `app.models`：读出端点、文本模型与图片模型的合并目录，提供目录的写入过程，并负责按会话、助手定义与设置解析出实际使用的模型实例。它预装于 `App`；字段含义、出厂条目与模型解析规则见[模型目录](../../host/guide/settings.md)，本页说明插件本身提供的内容与限制。

## 提供内容

| 项 | 内容 |
|---|---|
| 导出 | 包根导出 `ModelsPlugin`、`Models`、`modelsRoutes`、`ChatCompletionsModel`、`familyNames`、`listEndpoints`、`listImageModels`、`listModels`、`mergedEndpoints`、`mergedImageModels`、`mergedModels`、`modelById`、`resolveModel`、`endpointRowSchema`、`imageModelRowSchema`、`textModelRowSchema` 与类型 `EndpointRow`、`ImageModelRow`、`TextModelRow`、`ModelRequest`、`ResolvedModel`；插件目录内另导出 `MODEL_FAMILIES` 与类型 `ModelsDeps` |
| 插件 id | `models` |
| 服务字段 | `app.models`（`Models`） |
| 路由 | `models.endpoints.list` / `create` / `update` / `delete`、`models.textModels.list` / `create` / `update` / `delete` / `reset`、`models.imageModels.list` / `create` / `update` / `delete` / `reset`（`modelsRoutes`） |
| 库表 | `endpoints`、`models`、`image_models`（各为 `id` 与 `payload` 两列） |
| 设置项 | 不登记字段；写入时改动 `defaultModel`、`defaultImageModel`、`defaultMigrationModel`、`namingModel` 的取值 |

`install` 创建 `Models` 实例，挂到 `app.models`，并把 `modelsRoutes` 加入 `app.routes`。

## 目录读取

`Models.endpoints()`、`textModels()`、`imageModels()` 返回合并后的清单：出厂条目与数据库记录按 `id` 叠加，同 `id` 以数据库记录为准，数据库独有的条目排在出厂条目之后。

- 目录文档由 `catalogDocument` 组装：合并后的三组清单加上当前设置中的默认项取值。
- 目录文档中，数据库中已有记录的图片模型带 `custom: true`（包括自行创建的条目与改过的出厂条目）；该标记在写入数据库之前被去除，因此 `models.imageModels.list` 返回的条目不含 `custom` 字段，`models.textModels.list` 与 `models.endpoints.list` 的条目同样不带该字段。

模型解析由 `resolveModel` 完成，顺序为会话记录的 `modelId`、助手定义的 `modelId`、按工作区作用域读取的 `defaultModel`；三级都无法解析时返回 `model-missing`，`id` 不在目录中或端点缺少 `baseUrl` 时同样返回 `model-missing`。`modelById` 按给定 id 解析并返回模型与请求参数；`familyNames()` 返回当前支持的协议族名称。

## 目录写入

每条写入过程都先按合并后的目录组装完整文档、算出新文档，再写库，写库后重新读取配置（`app.config.reload()`）并刷新运行中会话的模型选择（`app.sessions.refreshModels()`）。写入过程返回该组的最新清单。

| 组 | 过程 | 说明 |
|---|---|---|
| 端点 | `models.endpoints.list` | `{ endpoints }` |
| 端点 | `models.endpoints.create` | 入参 `{ endpoint }`；`endpoint.id` 必填且不得与现有 id 重复 |
| 端点 | `models.endpoints.update` | 入参 `{ id, change }`；`change.id` 只能与 `id` 相同；填写非空 `apiKey` 且尚未设置 `defaultModel` 时，该端点上标记 `primary: true` 的模型被设为 `defaultModel` |
| 端点 | `models.endpoints.delete` | 入参 `{ id }`；端点下仍有文本模型或图片模型时返回 `endpoint-in-use` |
| 文本模型 | `models.textModels.list` | `{ models }` |
| 文本模型 | `models.textModels.create` / `update` / `delete` | 入参 `{ textModel }` 或 `{ id, change }` 或 `{ id }`；`reasoningLevels` 中的取值必须是内核支持的档位 |
| 文本模型 | `models.textModels.reset` | 把出厂内置模型恢复为出厂定义 |
| 图片模型 | `models.imageModels.list` | `{ imageModels }` |
| 图片模型 | `models.imageModels.create` / `update` / `delete` / `reset` | 入参同文本模型一组（创建为 `{ imageModel }`） |

删除文本模型或图片模型时，指向被删条目的默认项会被改到同一端点上的剩余条目（`defaultModel`、`namingModel`、`defaultImageModel`），`defaultMigrationModel` 找不到同端点的替代项时恢复为出厂值；工作区层的默认值也一并调整。

## 限制与错误码

| 错误码 | 触发条件 |
|---|---|
| `endpoint-id-missing` / `model-id-missing` / `image-model-id-missing` | 新增条目缺少非空 `id` |
| `endpoint-exists` / `model-exists` / `image-model-exists` | 新增条目的 `id` 已在目录中 |
| `endpoint-id-immutable` / `model-id-immutable` / `image-model-id-immutable` | `change.id` 与现有 `id` 不同 |
| `endpoint-missing` / `model-missing` / `image-model-missing` | 修改、删除或重置的 `id` 不在目录中 |
| `endpoint-factory-managed` | 删除出厂内置端点 |
| `endpoint-in-use` | 删除仍被模型引用的端点 |
| `model-on-catalog-endpoint` | 在出厂内置端点上新增、修改或删除文本模型，以及删除出厂内置文本模型 |
| `model-endpoint-missing` / `image-model-endpoint-missing` | 条目未指定端点，或指定的端点不在目录中 |
| `model-reasoning-level-unknown` | `reasoningLevels` 中出现内核不支持的档位 |
| `model-not-in-catalog` / `image-model-not-in-catalog` | 重置的 `id` 不是出厂内置条目 |
| `model-reset-endpoint-mismatch` | 重置的模型当前所在的端点与出厂定义不同 |
| `image-model-factory-managed` | 删除 id 属于出厂内置的图片模型（修改之后仍被拒绝） |
| `model-family-unsupported` | 解析模型时遇到当前版本不支持的 `family` |

## 与设置、会话和助手定义的关系

- 默认项存在设置中：`defaultModel`、`defaultImageModel`、`defaultMigrationModel`、`namingModel` 的写入与复位经 `app.settings` 完成，见[设置](../../host/guide/settings.md)。
- 会话在创建、换模型与刷新模型时调用 `resolveModel`，解析结果的 `modelId` 写入会话记录，见[上下文与模型](../../host/guide/sessions.md)。
- 助手定义中的 `modelId` 是解析的第二级，见[助手定义](../../host/guide/settings.md)。
- 图片模型清单供 `generate_image` 使用，`app.config.imageModels` 由配置插件提供。

## 卸载

插件未定义 `uninstall`：`app.unuse("models")` 与 `app.stop()` 移除 `models.*` 路由与 `app.models` 字段，数据库中的目录记录与配置不变。未安装时没有目录写入过程，`resolveModel` 之类导出的函数仍可在包外单独调用，但需要自行提供依赖。

## 相关链接

- [插件](index.md)：插件接口与装配顺序
- [模型目录](../../host/guide/settings.md)：字段、出厂条目与解析规则
- [设置](../../host/guide/settings.md)：默认项所在的两层文件
- [会话](../../host/guide/sessions.md)：会话的模型选择与思考档位
- [SQLite 存储](sqlite-store.md)：`endpoints`、`models`、`image_models` 表
- [配置插件](config.md)：`app.config` 的合并与重新读取
