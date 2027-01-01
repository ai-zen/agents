# 用户工具（user-tools）

`UserToolsPlugin` 注册来源 `user-tools`，把磁盘上的 `.js` / `.mjs` 文件逐个加载为工具：`<项目>/.agents/tools/` 与 `<数据根>/v2/tools/`。需要在项目或数据根中追加工具、而不改动宿主装配时安装该插件。

## 提供内容

| 项 | 值 |
|---|---|
| 导出 | `UserToolsPlugin` |
| 插件 id | `user-tools` |
| 来源 id | `user-tools` |
| 候选维度 | `tools`；名称由各文件的导出内容决定 |
| 路由、设置项、事件、服务 | 无 |
| `requires` / `needs` | 无；`install` 仅调用 `app.sources.register(userToolSource(app))` |

## 目录与查找顺序

1. `<项目>/.agents/tools`
2. `<数据根>/v2/tools`（`paths.generationDir` 下的 `tools`）

- 只读取 `.js` 与 `.mjs` 文件；同一目录内按文件名排序后依次处理。
- 文件名（去掉扩展名）在较近的目录已经出现过时，较远目录的同名文件不再读取，即使较近的那一份加载失败。
- 扫描结果按工作目录缓存；`forget(cwd)` 后重新扫描（见[刷新](../../host/guide/capabilities.md)）。

## 导出形式

默认导出优先，其次看模块本身，或再向内一层的 `default`。可识别的形式有：

- 工具对象：含非空字符串 `name`、字符串 `description`、对象类型的 `parameters` 与函数 `call`。
- `{ function, exec }`：`function` 需含非空 `name` 与对象类型的 `parameters`（`description` 缺失时按空串处理），`exec` 作为工具回调。
- `{ function, callback }`：同上，使用 `callback` 作为工具回调。

无法识别的导出记录 `[usertools] {path} — Unrecognized tool format` 并跳过该文件；导出为空对象时直接跳过，不记录日志。文件示例见[工具](../../host/guide/capabilities.md)。

## 加载行为

- 源码中不含 `export` 的文件不会被执行，记录 ``[usertools] <path> — no `export` in source — not a tool module, skipped without evaluating`` 后跳过。
- 导入为 ESM 动态导入，并附带 `?t=<时间戳>` 查询参数；默认超时 5000 毫秒，超时错误文案为 `Importing the user tool module timed out after {timeoutMs}ms`。
- 加载期间拦截 `process.exit` 与 `process.abort`（抛出 `UserToolExitError`），并把 `console.log`、`console.info`、`console.debug` 重定向到 stderr。
- 加载失败或超时记录 `[usertools] {path} — failed to load — {why}` 并跳过该文件，不影响其他文件。
- 工具名已被先前加载的文件占用时跳过，并记录 `[usertools] {path} — tool name "{name}" is already exported by {taken}; skipped`。

## 使用与配置

```ts
app.use(new UserToolsPlugin());
```

- 可选插件，`agents-host` 已装配；在 `app.start()` 之前登记。
- 新增或修改工具文件后，通过 `workspace.reload` 或设置项 `autoRefreshTools` 对应的自动刷新使新清单生效（见[刷新](../../host/guide/capabilities.md)）。
- 这些工具没有所需域与模型输入要求，只受助手定义的 `permissions.tools` 控制；被排除的工具不进入模型的能力清单。

## 与其他模块的关系

- [工具](../../host/guide/capabilities.md)：用户工具的文件示例与使用总览。
- [用户插件](user-plugins.md)：磁盘上的插件目录与 `plugin.json`，与本页的工具文件属于不同机制。
- [能力概览与权限](../../host/guide/capabilities.md)：同名候选的取舍与权限判定。

## 相关链接

- [插件](index.md)
- [内置工具](builtin-tools.md)
- [技能](skills.md)
