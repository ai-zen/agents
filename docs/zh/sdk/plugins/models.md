# 模型目录插件（models）

`models` 插件提供 `app.models`：读取 `<数据根>/v2/models.json` 与出厂条目合并后的端点、文本模型与图片模型目录，提供目录的写入过程，并负责按会话、助手定义与设置解析出实际使用的模型实例。它预装于 `App`；字段含义、出厂条目与模型解析规则见[模型目录](../../host/guide/settings.md)，本页说明插件本身提供的内容与限制。

## 提供内容

| 项 | 内容 |
|---|---|
| 导出 | 包根导出 `ModelsPlugin`、`Models`、`modelsRoutes`、`ChatCompletionsModel`、`familyNames`、`listEndpoints`、`listImageModels`、`listModels`、`merged`、`modelById`、`resolveModel`、`modelsFileAt`、`parseModelsDocument`、`writeModelsDocument`、`endpointRowSchema`、`imageModelRowSchema`、`textModelRowSchema` 与类型 `ModelsDocumentRows`、`ModelsFile`、`ModelsParse`、`EndpointCapabilities`、`EndpointRow`、`ImageModelRow`、`TextModelRow`、`TextModelWithEndpoint`、`ModelRequest`、`ResolvedModel`；插件目录内另导出 `MODEL_FAMILIES` 与类型 `ModelsDeps` |
| 插件 id | `models` |
| 服务字段 | `app.models`（`Models`） |
| 路由 | `models.endpoints.list` / `create` / `update` / `delete`、`models.text_models.list` / `create` / `update` / `delete` / `reset`、`models.image_models.list` / `create` / `update` / `delete` / `reset`（`modelsRoutes`） |
| 文件 | 用户级 `<数据根>/v2/models.json`（JSONC，可写注释，权限 `0600`） |
| 设置项 | 不登记字段；写入时改动 `default_model`、`default_image_model`、`default_migration_model`、`naming_model` 的取值 |

`install` 创建 `Models` 实例，挂到 `app.models`，执行一次 `await models.reload()`，并把 `modelsRoutes` 加入 `app.routes`。

## 目录读取

目录文件形状为 `{ "endpoints": [...], "text_models": [...], "image_models": [...] }`，每行是一个记录对象（`id` 加该组字段）。文件是用户层：出厂 id 的行是覆盖行，其它 id 的行是自定义条目；有效目录 = 出厂条目加文件行按 `id` 叠加，同 `id` 以文件行为准（覆盖行留在出厂条目的次序位置，自定义条目排在出厂条目之后）。文件不存在时有效目录就是出厂那一份。

- `Models.endpoints()`、`text_models()`、`image_models()` 返回合并后的清单；`Models.endpoint(id)` 返回解析后的端点，`Models.model(id)` 返回 `{ model, endpoint }`，模型不存在、其端点不存在或端点 `base_url` 为空时返回 `undefined`。
- 读取时按记录字段归一化：缺失的名字、默认参数、请求头与能力位取默认值；未知字段告警一次并忽略，不合法字段按[模型目录](../../host/guide/settings.md)所列字段规则处理。目录列表不返回 `custom` 字段。
- 文件可写注释（JSONC）。文件无法读取、不是对象或存在语法错误时，错误记入日志，目录只提供出厂条目，原文件保持不变；此时任何目录写入都返回 `config-unreadable`，不会覆盖坏文件。
- 文件写入经临时文件加改名完成，写后权限为 `0600`。

模型解析由 `resolveModel` 完成，顺序为会话记录的 `model_id`、助手定义的 `model_id`、按工作区作用域读取的 `default_model`；三级都无法解析时返回 `model-missing`，`id` 不在目录中或端点缺少 `base_url` 时同样返回 `model-missing`。`modelById` 按给定 id 解析并返回模型与请求参数；`familyNames()` 返回当前支持的协议族名称。

## 目录写入

每条写入过程都先按合并后的目录组装完整文档、算出新文档，再更新 `models.json`（出厂 id 的新行写成覆盖行，等于出厂定义的行被删掉，其它 id 的行写成自定义行），随后重新读取目录（`app.models.reload()`）并刷新运行中会话的模型选择（`app.sessions.refreshModels()`）。新增、修改与复位返回写后的那一条（`{ endpoint }` / `{ textModel }` / `{ imageModel }`），删除返回 `{ changed }`。

| 组 | 过程 | 说明 |
|---|---|---|
| 端点 | `models.endpoints.list` | `{ endpoints }` |
| 端点 | `models.endpoints.create` | 入参 `{ endpoint }`；`endpoint.id` 必填且不得与现有 id 重复 |
| 端点 | `models.endpoints.update` | 入参 `{ endpoint_id, change }`；`change.id` 只能与 `endpoint_id` 相同；填写非空 `api_key` 且尚未设置 `default_model` 时，该端点上标记 `primary: true` 的模型被设为 `default_model` |
| 端点 | `models.endpoints.delete` | 入参 `{ endpoint_id }`，返回 `{ changed }`；端点下仍有文本模型或图片模型时返回 `endpoint-in-use` |
| 文本模型 | `models.text_models.list` | `{ text_models }` |
| 文本模型 | `models.text_models.create` / `update` / `delete` | 入参 `{ textModel }`、`{ text_model_id, change }` 或 `{ text_model_id }`（删除返回 `{ changed }`）；`reasoning_levels` 中的取值必须是内核支持的档位 |
| 文本模型 | `models.text_models.reset` | 入参 `{ text_model_id }`；删除文件中该出厂模型的覆盖行，恢复为出厂定义并返回 `{ textModel }` |
| 图片模型 | `models.image_models.list` | `{ image_models }` |
| 图片模型 | `models.image_models.create` / `update` / `delete` / `reset` | 入参同文本模型一组（创建为 `{ imageModel }`，更新为 `{ image_model_id, change }`，删除与复位为 `{ image_model_id }`；删除返回 `{ changed }`，其余返回 `{ imageModel }`） |

删除文本模型或图片模型时，指向被删条目的默认项会被改到同一端点上的剩余条目（`default_model`、`naming_model`、`default_image_model`），`default_migration_model` 找不到同端点的替代项时恢复为出厂值；工作区层的默认值也一并调整。

## 出网转换

模型发请求前分两层转换。业务转换把内部消息变成中立消息（`IRMessage`）：`asset` 段按 `assets` 展开（该端点已有 `file_id` 时为文件段，否则图片为 `data:` URL 的图片段、其它文件为 `data:` URL 的文件段；素材缺失或 `declaration.input` 不含该类输入时改为文本说明）；`source.kind` 不是 `user` 的消息在正文前加一行来源注释 `// this message was pushed automatically by <label> (<created_at>)`（数组正文则在开头插入一个文本段）。方言层只做中立段到本家协议字段的同步映射。

## 限制与错误码

| 错误码 | 触发条件 |
|---|---|
| `config-unreadable` | `models.json` 无法读取、不是 JSON 对象或有语法错误时写入目录（不覆盖原文件） |
| `endpoint-id-missing` / `model-id-missing` / `image-model-id-missing` | 新增条目缺少非空 `id` |
| `endpoint-exists` / `model-exists` / `image-model-exists` | 新增条目的 `id` 已在目录中 |
| `endpoint-id-immutable` / `model-id-immutable` / `image-model-id-immutable` | `change.id` 与现有 `id` 不同 |
| `endpoint-missing` / `model-missing` / `image-model-missing` | 修改、删除或重置的 `id` 不在目录中 |
| `endpoint-factory-managed` | 删除出厂内置端点 |
| `endpoint-in-use` | 删除仍被模型引用的端点 |
| `model-on-catalog-endpoint` | 在出厂内置端点上新增、修改或删除文本模型，以及删除出厂内置文本模型 |
| `model-endpoint-missing` / `image-model-endpoint-missing` | 条目未指定端点，或指定的端点不在目录中 |
| `model-reasoning-level-unknown` | `reasoning_levels` 中出现内核不支持的档位 |
| `model-not-in-catalog` / `image-model-not-in-catalog` | 重置的 `id` 不是出厂内置条目 |
| `model-reset-endpoint-mismatch` | 重置的模型当前所在的端点与出厂定义不同 |
| `image-model-factory-managed` | 删除 id 属于出厂内置的图片模型（修改之后仍被拒绝） |
| `model-family-unsupported` | 解析模型时遇到当前版本不支持的 `family` |

## 与设置、会话和助手定义的关系

- 默认项存在设置中：`default_model`、`default_image_model`、`default_migration_model`、`naming_model` 的写入与复位经 `app.settings` 完成，见[设置](../../host/guide/settings.md)。
- 会话在创建、换模型与刷新模型时调用 `resolveModel`，解析结果的 `model_id` 写入会话记录，见[上下文与模型](../../host/guide/sessions.md)。
- 助手定义中的 `model_id` 是解析的第二级，见[助手定义](../../host/guide/settings.md)。
- 图片模型清单供 `generate_image` 使用，直接读 `app.models.image_models()`。

## 卸载

插件未定义 `uninstall`：`app.unuse("models")` 与 `app.stop()` 移除 `models.*` 路由与 `app.models` 字段，`models.json` 与出厂条目不变。未安装时没有目录写入过程，`resolveModel` 之类导出的函数仍可在包外单独调用，但需要自行提供依赖。

## 相关链接

- [插件](index.md)：插件接口与装配顺序
- [模型目录](../../host/guide/settings.md)：字段、出厂条目与解析规则
- [设置](../../host/guide/settings.md)：默认项所在的两层文件
- [会话](../../host/guide/sessions.md)：会话的模型选择与思考档位
- [SQLite 存储](sqlite-store.md)：运行数据的数据库（模型目录不在其中）
