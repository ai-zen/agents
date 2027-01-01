# 升级（upgrades）

`UpgradesPlugin`（id `upgrades`）挂载 `app.upgrades`（`Upgrades`）并提供 `upgrades.upgrade`，负责版本校验、写入版本锁定记录与请求进程退出。由客户端发起宿主升级时安装该插件；升级流程与启动器选项见[升级](../../host/reference.md)。

## 选项与提供内容

```ts
new UpgradesPlugin({ requestExit: (code) => process.exit(code) });
```

| 项 | 值 |
|---|---|
| 导出 | `UpgradesPlugin`、`Upgrades`、`UPGRADE_EXIT_CODE`（`75`）、`HOST_PACKAGE`（`@ai-zen/agents-host`） |
| 插件 id | `upgrades` |
| 构造参数 | `{ requestExit }`：升级请求被接受后以退出码 `75` 请求进程退出 |
| 服务 | `app.upgrades`（`Upgrades`）：`upgrade`、`start`、`close` |
| 路由 | `upgrades.upgrade { version }` → `{ version, restarting: true }` |
| 锁定记录 | `<数据根>/v2/run/next-version.json`（`{ version, requestedAt }`） |
| `requires` / `needs` | 无 |

`install` 挂载服务、添加路由后立即执行 `start()`；`uninstall` 执行 `close()`。

## `upgrades.upgrade`

| 步骤 | 行为 |
|---|---|
| 版本号 | 必须符合 `^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$`，否则返回 `version-invalid`（`"{version}" is not a valid concrete version: the client chooses versions, and the host accepts explicit version numbers only`），此时不写文件、不请求退出 |
| 可用性 | 与当前已安装版本相同即视为可用，否则访问 `https://registry.npmjs.org/@ai-zen/agents-host/<version>`；非 2xx 或请求失败时返回 `version-not-available`（`Cannot upgrade to "{version}": the registry has no such version, and neither does the disk`）；访问失败时另记录一行告警（`Cannot reach the registry for "{url}": {why}`） |
| 落盘 | 可用时先写入 `next-version.json` |
| 退出 | 随后调用 `requestExit(75)`，返回 `{ version, restarting: true }` |

写入失败时锁定记录不留下半份文件（先写临时文件再改名）。每次接受升级请求都会更新锁定记录并调用一次 `requestExit`。

## 锁定记录的清理

- `install` 时（`start()`）：若锁定记录的版本与当前已安装版本相同，删除该文件——它是上次启动时留下的。
- `uninstall` 时（`close()`）：当前没有进行中的升级时删除该文件（正常停机）；接受过升级请求后保留，供下次启动时重新安装。
- 文件不存在、或内容不是 `{ version, requestedAt }` 的形式时按没有锁定记录处理。

## 与其他模块的关系

- [升级](../../host/reference.md)：客户端如何调用 `upgrades.upgrade`、`--launcher` 与自动重启。
- [对外服务（trpc）](trpc.md)：`upgrades.upgrade` 经 WebSocket 上的 tRPC 暴露；`host.shutdown` 由该插件的 `requestShutdown` 接入生命周期。
- [运行环境](../../host/reference.md)：`run/` 下的锁定记录与发现文件。
- [插件](index.md)：插件接口与内置插件清单。

## 相关链接

- [升级](../../host/reference.md)
- [对外服务（trpc）](trpc.md)
- [运行环境](../../host/reference.md)
- [插件](index.md)
