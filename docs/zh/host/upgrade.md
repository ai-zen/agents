# 升级

升级由客户端发起，宿主负责执行。在终端客户端中通常使用 `/upgrade` 命令。

## 流程

1. 客户端调用 `host.upgrade`，参数为 `{ version }`。版本号必须为完整的三段式版本号（可带预发布或构建后缀）；宿主不接受「最新版」这类选择，版本选择由客户端负责。
2. 宿主检查该版本是否可用：与当前已安装版本相同则直接视为可用，否则访问 `https://registry.npmjs.org/@ai-zen/agents-host/<version>` 进行确认。
3. 可用时写入 `<数据根>/v2/run/next-version.json`（`{ version, requestedAt }`），返回 `{ version, restarting: true }`，随后以退出码 `75` 退出。
4. 下次启动时，若锁定版本与已安装版本相同，则清除锁定记录；正常停机时若并非正在升级，也会清除锁定记录。

## 自动重启

`--launcher` 用于告知宿主本机存在启动器。携带该选项启动时，`host.initialize` 的应答中 `launcher` 为 `true`，客户端据此得知升级后会由启动器重新安装并启动宿主；未携带该选项时，宿主以退出码 75 退出后由外部负责启动进程。

## 生命周期接口

`host.shutdown` 与升级退出都依赖生命周期接口。若 App 启动时未接入该接口（例如自行嵌入 SDK 的场景），`host.shutdown` 会返回 `lifecycle-missing`；升级退出由 `UpgradesPlugin` 自己的处理函数负责，嵌入 SDK 的 App 也需要在那里提供。
