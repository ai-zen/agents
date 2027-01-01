# 用户插件（user-plugins）

`UserPluginsPlugin`（id `user-plugins`）负责数据根中的用户插件：扫描 `<数据根>/v2/plugins/`、读取各目录的 `plugin.json`、导入入口模块并按依赖顺序安装，同时提供 `app.userPlugins` 与 `userPlugins.list` / `userPlugins.setEnabled` / `userPlugins.reload`。需要让磁盘上的插件扩展宿主时安装该插件；插件接口与内置插件清单见[插件](index.md)，插件文案的译文见[插件文案](i18n.md)。

## 提供内容

| 项 | 值 |
|---|---|
| 导出 | `UserPluginsPlugin`、`UserPlugins` |
| 插件 id | `user-plugins` |
| 服务 | `app.userPlugins`（`UserPlugins`）：`listing`、`setEnabled`、`reload`、`unload` |
| 路由 | `userPlugins.list`（查询）、`userPlugins.setEnabled`（变更）、`userPlugins.reload`（变更）；`setEnabled` 返回写后的那一条 `{ plugin }`，`reload` 返回最新清单 |
| 扫描目录 | `<数据根>/v2/plugins/`（`paths.pluginsDir`） |
| 状态文件 | `<数据根>/v2/plugins.json`（`paths.pluginsFile`） |
| 设置项、通知、事件、管线 | 无 |
| `requires` / `needs` | 无 |

`install` 挂载服务与路由后立即扫描目录并安装用户插件；`uninstall` 卸载它加载过的全部用户插件（`app.unuse("user-plugins")` 因此同时卸下这些插件）。`agents-host` 把该插件排在装配顺序的最后：数据根中的用户插件可能 `requires` 前面的插件，安装它们时那些插件必须已经就位。

未安装时不扫描任何内容：`app.userPlugins` 为 `undefined`，`userPlugins.*` 路由不在 `app.routes` 中，`plugins.json` 也不会被读取或写入。

## 目录结构与 plugin.json

每个插件占用一个目录，位于 `<数据根>/v2/plugins/<id>/`：

```
<数据根>/v2/plugins/greeting/
├── plugin.json
└── index.mjs
```

`plugin.json`：

```json
{ "entry": "index.mjs", "requires": ["settings"] }
```

- `entry` 必填：相对路径，解析后必须仍位于该插件目录内（绝对路径或越出目录均无效）。
- `requires` 可选，默认为 `[]`；其中填写的是**已安装插件的 id**（可引用出厂插件，例如 `trpc`、`settings`）。
- 可以填写 `id`，但填写时必须与目录名一致。
- 入口的默认导出为一个函数（`install(app)`，同步或异步均可），或一个包含 `install`（以及可选 `uninstall`）方法的对象。入口以 ESM 动态导入，每次重载会附带新的查询参数，因此模块级状态每次都会重新初始化。
- 只有该目录下的子目录是候选，直接放在这一层的文件不参与；目录不存在时视为没有插件，并且不会创建该目录。

## 加载行为

- 候选按其目录名（即插件 id）排序处理；清单不合格（缺 `plugin.json`、不是有效 JSON、`entry` 或 `requires` 不合规、`id` 与目录名不一致）的目录各自记一条失败原因，其余插件照常安装。
- 依赖按 `requires` 解析：已安装的插件（含出厂插件）才算满足。一轮安装结束后仍有缺口的插件记为 `failed`，`reason` 列出缺少的插件 id。
- 与出厂插件同名的目录不会覆盖出厂插件，该行记为 `failed`（`id-is-factory`）。
- 安装失败（入口无法加载、入口的默认导出不是 `install` 函数或对象、`install` 抛出、依赖缺失）只影响该插件：已挂载的服务字段、路由、设置键、管线与通知全部回滚，其余用户插件与宿主照常启动；每条失败都写一行日志，`userPlugins.list` 的 `reason` 给出同样的句子。
- 出厂插件与用户插件的记录都出现在 `userPlugins.list` 中，出厂行的 `origin` 为 `factory`，不可停用。

## 状态记录

状态记录在 `<数据根>/v2/plugins.json`（记录停用了哪些 id），内容为 `{ "disabled": ["id", …] }`。文件中不认识的 id 按原样保留。每个插件对应一行记录：

| 字段 | 取值 |
|---|---|
| `id` | 插件 id |
| `origin` | `factory` / `user` |
| `enabled` | 期望的启用状态（出厂插件一律为 `true`） |
| `state` | `installed` / `disabled` / `failed` |
| `reason` | 失败原因，失败时出现（状态文件损坏时不带原因），例如 `manifest-missing`、`manifest-id-mismatch`、`manifest-entry-outside`、`entry-unloadable`、`entry-not-install`、`id-is-factory`、`install-threw`、`requires-missing`，会转换为可读文案 |

`plugins.json` 无法读取、不是有效 JSON 或结构不符合 `{ "disabled": ["id", …] }` 时，所有用户插件都不安装（`state` 为 `failed`、`enabled` 为 `false`），`userPlugins.list` 的顶层 `stateError` 说明原因，日志中记录一条 `No user plugin was installed: {why}`；此时写入启停状态的过程返回 `config-unreadable`，不写入任何内容。

## 管理过程

管理通过以下过程完成（由 `UserPluginsPlugin` 提供），均在运行中的 App 上即时生效：

| 过程 | 作用 |
|---|---|
| `userPlugins.list` | 返回全部记录：`{ plugins: [...], stateError? }` |
| `userPlugins.setEnabled { plugin_id, enabled }` | 停用：卸载插件并记录到 `plugins.json`；启用：写入状态文件后从磁盘读取并安装。返回该插件写后的记录 `{ plugin }` |
| `userPlugins.reload` | 卸载全部已安装的用户插件，重新扫描目录、读取文件并安装，返回最新清单 |

`userPlugins.setEnabled` 的错误与边界情况：

| 情况 | 结果 |
|---|---|
| `plugin_id` 是出厂插件 | `plugin-not-toggleable`（`Cannot disable factory plugin "{id}": factory plugins ship with the product and cannot be disabled`），不写入状态文件 |
| 当前层级没有该 `plugin_id` 的用户插件 | `plugin-missing`（`This layer has no user plugin with id "{id}"`） |
| `plugins.json` 已损坏 | `config-unreadable`，不写入任何内容 |
| 停用的插件仍被其他插件依赖 | 卸载被拒绝（`plugin-in-use`），状态文件不变，其余插件不受影响 |
| 启用的插件依赖未装齐、入口有问题或 `install` 抛出 | 不报错：该行停在 `state: "failed"`，`reason` 说明原因 |

- 停用后该插件挂载的服务字段、路由、设置键与管线立即解除，宿主照常运行；`settings.json` 中它登记的设置键的值仍然保留，重启时作为未知键告警一次，重新启用后即可再次读取。
- `userPlugins.reload` 会重新导入模块，修改文件无需重启宿主；卸载按安装的逆序进行（依赖方先卸），再按依赖顺序装回，因此依赖链上的插件都能重新加载。

## 最小插件示例

**以磁盘上的用户插件形式**：将[最小插件示例](index.md)中的 `install` 写成默认导出，并添加一份 `plugin.json`：

```js
// <数据根>/v2/plugins/hello/index.mjs
export default {
  install(app) {
    app.pipeline("unknownTool", async (ctx, next) => {
      if (ctx.tool_call.function?.name === "hello") return "Tool \"hello\" does not exist.";
      return await next();
    });
  },
  uninstall(app) {
    // 在此撤销 install 中挂载的内容；路由、来源、设置键与管线会自动撤销
  },
};
```

```json
{ "entry": "index.mjs", "requires": [] }
```

放入 `<数据根>/v2/plugins/hello/` 后，执行 `userPlugins.reload`（或重启宿主，前提是已安装 `UserPluginsPlugin`）即可安装；`userPlugins.list` 中会出现一行 `{ id: "hello", origin: "user", state: "installed" }`。磁盘上的入口按 ESM 直接导入，不做转译；如需使用带类型注解的插件，请先编译为 `.mjs`。

## 与其他模块的关系

- [插件](index.md)：`Plugin` 接口、装配与回滚规则、内置插件清单。
- [插件文案](i18n.md)：用户插件新增的文案可在 `install` 中通过 `app.translator.register` 登记，安装卸载时自动撤回。
- [运行环境](../../host/reference.md)：数据根下 `plugins/` 与 `plugins.json` 的位置。
- [对外服务（trpc）](trpc.md)：`userPlugins.*` 路由与用户插件新增的路由经该插件暴露，运行期安装的插件路由在下一次连接生效。

## 相关链接

- [插件](index.md)
- [插件文案](i18n.md)
- [对外服务（trpc）](trpc.md)
- [运行环境](../../host/reference.md)
