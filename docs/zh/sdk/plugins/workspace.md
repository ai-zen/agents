# 工作区插件（workspace）

`workspace` 插件提供 `app.workspaces`：把工作目录绑定为工作区记录，汇总各来源提供的能力候选，并挂出 `workspace.*` 过程。它预装于 `App`；会话属于某个工作区，工具、技能与 MCP 的装配也以工作区目录为准。

## 提供内容

| 项 | 内容 |
|---|---|
| 导出 | 包根导出 `WorkspacePlugin`、`Workspaces`、`Workspace`、`Sources`、`assemble`、`workspaceRoutes`、`workspaceRowSchema` 与类型 `WorkspaceRow`、`Candidate`、`Candidates`、`Source`、`Assembly`、`AssemblyRequest`、`AssemblyShape`、`Rejection`、`ReloadCounts`、`ReloadedSource`、`ReloadStage`、`WorkspaceReloadReport`；插件目录内另导出 `DomainName`、`REREAD_STAGES` 与类型 `WorkspacesDeps`、`WorkspaceDeps` |
| 插件 id | `workspace` |
| 服务字段 | `app.workspaces`（`Workspaces`） |
| 路由 | `workspace.list`、`workspace.ensure`、`workspace.remove`、`workspace.rename`、`workspace.files`、`workspace.reload`（`workspaceRoutes`） |
| 库表 | `workspaces`（`id`、`payload`，生成列 `cwd`（唯一索引）与 `createdAt`） |
| 事件 | `workspace.created`、`workspace.removed`、`workspace.refreshed` |
| 设置项 | 不登记字段；删除工作区时丢弃该目录的项目层设置缓存 |

工作区记录：`{ id, cwd, name, createdAt }`。`cwd` 为解析后的绝对路径。

## 过程

| 过程 | 入参 | 返回 |
|---|---|---|
| `workspace.list` | 无 | `{ workspaces }` |
| `workspace.ensure` | `{ cwd, name? }` | `{ workspace }`；`cwd` 解析为绝对路径后必须是已存在的目录，否则返回 `cwd-not-directory`；该目录已有工作区时返回既有记录，否则新建（`name` 默认为目录名） |
| `workspace.remove` | `{ workspaceId }` | `{ sessions, messages, inbox }` |
| `workspace.rename` | `{ workspaceId, name }` | `{ workspace }`；工作区不存在时返回 `workspace-missing` |
| `workspace.files` | `{ workspaceId, query? }` | `{ state, files }`：`state` 为 `scanning` 或 `ready` |
| `workspace.reload` | `{ workspaceId }` | 刷新报告（见下文） |

- `workspace.remove` 先逐个删除该工作区下的会话（复用 `session.delete`），再删除工作区记录与运行中的工作区对象，随后丢弃该项目目录的设置缓存；返回被删除的会话 id、消息数与队列条目数。
- `workspace.rename` 只改动记录，不发出事件；`workspace.ensure` 只在新建记录时发出 `workspace.created`。
- `workspace.files` 供 `@` 补全使用：目录扫描在后台进行，尚未扫完时返回 `{ state: "scanning", files: [] }`，扫描完成后返回 `{ state: "ready", files }`；`query` 按路径的子串（不区分大小写）过滤。扫描跳过隐藏目录与 `node_modules`、`.git`、`dist`、`build`、`coverage`、`.next`、`target`、`vendor`，最多向下 6 层、最多列出 500 个文件、总时限 5 秒；结果缓存 15 秒，缓存过期后重新扫描。工作区不存在时返回 `workspace-missing`，其 `cwd` 已不是目录时返回 `workspace-cwd-missing`。

## 刷新报告

`workspace.reload` 的返回（`WorkspaceReloadReport`）：

| 字段 | 含义 |
|---|---|
| `workspaceId` / `cwd` | 被刷新的工作区与目录 |
| `live` | 该工作区当时是否有运行中的工作区对象 |
| `reread` | 两个重新读取步骤是否成功：`config`（`app.config.reload()`）与 `definitions`（`app.definitions.load()`） |
| `errors` | 失败步骤与原因，`stage` 取 `config` 或 `definitions` |
| `sources` | 每个来源的候选数量（`counts` 按 `tools` / `skills` / `mcps` 三个维度）与 `failed` 标记 |
| `available` | 各维度候选总数 |
| `notRefreshed` | 其他工作区的 id、`cwd` 与 `live`（本过程只刷新指定工作区） |

流程：重新读取配置与助手定义（失败时记录告警并把原因放进 `errors`，该工作区继续使用上一次的读取结果）；配置重新读取成功后刷新运行中会话的模型选择；丢弃运行中工作区对象的发现结果，对每个来源先 `forget` 再 `discover`（某个来源出错时记入 `failed` 并告警）；统计各来源的候选数量；按新的装配结果为运行中会话重新装配工具清单。完成后发出 `workspace.refreshed`（`workspaceId`、`cwd`、`live`、`available`、`seated`），其中 `seated` 为重新装配的会话数量，该字段不出现在过程的返回值中。

## 工作区对象与能力装配

`app.workspaces.open(id)` 返回一个 `Workspace` 对象并发起该目录的来源发现；会话唤醒时通过它取装配结果：

- `Workspace.discover()` 依次调用每个来源的 `discover(cwd)`，某个来源出错时记录告警并跳过；发现结果按目录缓存，`forget()` 丢弃缓存。
- `Workspace.assembly({ model, permissions, shape })` 调用 `assemble()`：收集各来源的候选，同名候选以后登记的来源为准，再按域是否已安装（`missing-domain`）、模型输入（`model-input`）、权限（`not-allowed` / `denied`）与形态（`excluded`）剔除并记录原因。规则的完整说明见[能力](../../host/guide/capabilities.md)。
- 自定义来源通过 `app.sources.register(source)` 登记（`Source` 接口：`discover`、`forget?`、`candidates`、`instantiate`）；同一 `id` 不能登记两次。

## 限制与错误码

| 错误码 | 触发条件 |
|---|---|
| `cwd-not-directory` | `workspace.ensure` 的 `cwd` 不是已存在的目录 |
| `workspace-missing` | 工作区记录不存在：`workspace.rename`、`workspace.files`、`workspace.reload` 与 `open` / `assembly` 等服务调用；`workspace.remove` 对不存在的 id 不报错，返回空清单与零计数 |
| `workspace-cwd-missing` | 工作区记录的 `cwd` 已不是目录（`workspace.files`） |

`workspace.ensure` 的 `cwd` 为空字符串时由入参校验拒绝（`input-invalid`）。同一目录只对应一个工作区：`cwd` 上的唯一索引与按 `cwd` 查询共同保证这一点。

## 与其他模块的关系

- 会话：`session.create` 校验工作区存在，唤醒时经 `app.workspaces.open` 取得装配结果；`session.list { workspaceId }` 按工作区过滤，见[会话](../../host/guide/sessions.md)。
- 设置：项目层设置按工作区目录读取（`<cwd>/.ai-zen/settings.json`），见[设置](../../host/guide/settings.md)。
- 能力来源：内置工具、技能、MCP、用户工具与平级会话工具都以 `Source` 的形式登记在 `app.sources`，见[能力](../../host/guide/capabilities.md)。
- MCP 与模型目录：`workspace.reload` 会重新读取配置与助手定义，因此模型目录与 MCP 配置的磁盘改动随该过程生效。

## 卸载

插件未定义 `uninstall`：`app.unuse("workspace")` 与 `app.stop()` 移除 `workspace.*` 路由与 `app.workspaces` 字段，工作区记录留在数据库中。内置插件没有通过 `requires` 依赖本插件，因此卸载不会被拒绝；会话的唤醒与装配依赖该服务，卸载后无法唤醒会话。

## 相关链接

- [插件](index.md)：插件接口与装配顺序
- [会话](../../host/guide/sessions.md)：工作区记录与会话的关系
- [能力](../../host/guide/capabilities.md)：来源、权限与刷新
- [设置](../../host/guide/settings.md)：项目层设置文件
- [配置插件](config.md)：`app.config` 的读取与重新读取
- [SQLite 存储](sqlite-store.md)：`workspaces` 表
