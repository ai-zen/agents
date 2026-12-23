# 配置视图（config）

`config` 插件提供 `app.config`：把数据库中的端点、文本模型、图片模型记录叠加在出厂配置之上，给出只读的解析结果，供模型解析、会话与素材读取。该插件预装于 `App`；目录字段与写入接口见[模型目录](../../host/guide/settings.md)。

## 提供内容

| 项 | 内容 |
|---|---|
| 导出 | `ConfigPlugin`、`Config`（包根出口），以及类型 `ConfigEndpoint`、`ConfigModel`、`ConfigImageModel` |
| 插件 id | `config` |
| 服务字段 | `app.config`（`Config`） |
| 依赖 | `needs: ["store"]` |
| 路由、设置项、数据文件 | 无 |

`install` 创建 `new Config(app.seed.config, app.log, () => app.store, app.translator.t)`，挂到 `app.config` 后执行 `await config.reload()`。

## 读取接口

| 成员 | 结果 |
|---|---|
| `config.endpoint(id)` | 端点解析结果：`id`、`name`、`apiKey`、`baseUrl`、`description`、`capabilities`、`headers`，以及可选的 `providerSessionHeader` |
| `config.model(id)` | `{ model, endpoint }`；模型不存在、其端点不存在或端点 `baseUrl` 为空时返回 `undefined` |
| `config.model(id).model` | `id`、`name`、`endpointId`、`modelName`、`family`、`vision`、`reasoningLevels`、`defaultParams`，以及可选的 `contextWindow`、`maxOutputTokens`、`reasoningVisibility` |
| `config.imageModels` | 图片模型数组：`id`、`name`、`endpointId`、`modelName`，以及可选的 `defaultSize`、`defaultQuality` |

## 目录合并与重新读取

- 出厂条目来自 `app.seed.config`（默认为 `factoryDocuments()`），数据库记录来自 `app.store` 的 `endpoints` / `models` / `imageModels`。同 id 以数据库记录为准，数据库独有的 id 排在后面。
- `reload()` 重新读取并整组替换上述结果。调用时机为：本插件 `install`；模型目录写入流程（`models.*` 过程写库后）；`workspace.reload` 重新读取工作区时。
- 每次 `reload()` 都是一次完整重建，因此外部对数据库的改动在下一次重新读取后生效。

## 字段读取与告警

读取目录条目时，缺失或不合法的字段按下列方式处理，告警中各字段只报告一次：

| 情况 | 处理 |
|---|---|
| 条目内出现未知字段 | 告警 `无法读取「{id}」的 {cell}：是未知字段，已忽略`，该字段忽略 |
| 端点的 `headers` 不是对象 | 告警，该端点的请求不带这些请求头 |
| 端点的某个请求头值不是字符串 | 告警该请求头名称，跳过该项 |
| 端点的 `providerSessionHeader` 不是字符串 | 告警，不发送会话头；空字符串视为未配置 |
| 模型的 `reasoningVisibility` 不在 `text` / `summary` / `encrypted` 中 | 告警，不声明推理可见性 |
| 模型的 `defaultParams` 不是对象 | 告警，该模型的请求不带默认参数 |
| `contextWindow` / `maxOutputTokens` 不是正数 | 忽略该字段 |

缺少 `id` 的条目在读取时直接跳过，不进入结果。

## 使用与配置

- 预装：`builtinPlugins()` 包含 `new ConfigPlugin()`，`App` 构造时自动登记，`app.start()` 时安装。
- `needs: ["store"]`：存储服务尚未安装时本插件暂缓安装；若直到队列处理完毕仍没有插件提供 `store`，`app.start()` 以缺少服务失败。见[插件](index.md)。
- 模型解析读取 `config.model()`，三级解析顺序见[上下文与模型](../../host/guide/sessions.md)。
- 替换存储（例如[内存存储](memory-store.md)）无需改动本插件：它每次重新读取都取自 `app.store`。

## 卸载

插件未定义 `uninstall`：`app.unuse("config")` 与 `app.stop()` 只移除 `app.config` 字段。模型目录的 `models.*` 过程由模型目录插件提供，`config.agents.*` 过程由助手定义插件提供；目录数据保存在存储中，不随本插件卸载而删除。

## 相关链接

- [插件](index.md)：插件接口与装配顺序
- [模型目录](../../host/guide/settings.md)：端点、文本模型、图片模型的字段与写入过程
- [设置](../../host/guide/settings.md)：引用目录条目的默认字段
- [上下文与模型](../../host/guide/sessions.md)：模型解析顺序
- [SDK](../reference.md)：`App` 的出厂配置与嵌入式装配
