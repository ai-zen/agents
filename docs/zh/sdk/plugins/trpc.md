# 对外服务（trpc）

`TrpcPlugin`（id `trpc`，`requires: ["credentials"]`）在 `install` 中启动 WebSocket 监听并把 `app.trpc`（`TrpcServe`）挂到宿主上：先写入本机令牌（仅回环地址），再写发现文件 `run/host.json`，并把启动日志写入 `logs`。客户端需要连接宿主、或自行嵌入 SDK 时需要对外接口时安装该插件；最小嵌入示例与装配顺序见 [SDK](../reference.md)。

## 选项与提供内容

```ts
new TrpcPlugin({
  host: "127.0.0.1",                    // 监听地址
  port: 8790,                            // 0 表示由系统分配
  relay: undefined,                      // 可选：中继拨号器
  requestShutdown: () => {},             // 可选：接入 host.shutdown
});
```

| 项 | 值 |
|---|---|
| 导出 | `TrpcPlugin`、`TrpcServe`、`LOOPBACK_ADDRESS`（`127.0.0.1`）、`hostProcedure`、`hostStream` |
| 插件 id | `trpc` |
| 服务 | `app.trpc`（`TrpcServe`）：`url`、`procedure`（宿主使用的 `hostProcedure`）、`start`、`close` |
| 路由 | `host.initialize`、`host.diagnostics`、`host.shutdown`（随 `trpcRoutes` 一直提供），加上 `app.routes` 中各插件提供的域路由 |
| `requires` | `credentials`：本机令牌与令牌校验都归属该插件，未登记该插件时 `start()` 不会安装本插件 |

`relay` 为中继拨号器，签名为 `(accept, log) => Promise<{ close() }>`：`accept` 把中继上的连接当作一条 WebSocket 连接接入同一张路由表，`log` 把中继一侧的提示写成告警日志。`agents-host serve --relay` 经该选项接入中继（见[中继](../../relay/reference.md)）。

## 启动与停止

`install` 依次执行：

1. 监听地址为 `127.0.0.1` 时，先把本机令牌写入 `run/token`（`ensureLocalToken`，不存在时新建，note 为 `local`）；写入失败即中止，不会先占用端口；
2. 启动 WebSocket 监听，地址由 `port` 决定（`0` 由系统分配）；
3. 写出 `run/host.json`（`pid`、`url`、`version`、`dataRoot`、`started_at`）；写出失败时关闭监听并抛出原因；
4. 写入启动日志：`listening on {url}`、`version: {version}`、`discovery file: {file}`、`logs: {dir}`，再按监听地址输出 `credential file: {file}` 或 `Run "agents-host token create --note <note>" to mint a credential, then hand it to the device that connects`；
5. 传入 `relay` 时拨号注册。

`uninstall`（`app.stop()` 时）关闭中继与监听，并删除 `run/host.json`；从未成功监听的实例不会删除该文件。同一个 `TrpcServe` 不能启动两次。

## 路由表与令牌校验

- 路由表按**每条连接**重建：`hostRoutesOf(app)` 为 `trpcRoutes` 加 `app.routes`。运行期安装的用户插件只需向 `app.routes` 添加路由表，下一次连接即可调用，`host.initialize` 的 `procedures` 也会列出新名称。
- 客户端在连接参数中携带 `token`，每条 `hostProcedure` 都会校验：缺少令牌、令牌不属于本机或已撤销时返回 `unauthorized`（`invalid host access token`）。
- 自定义路由使用包根导出的 `hostProcedure`（已带令牌校验与统一错误格式）；需要声明订阅每帧结构的路由使用 `hostStream(frameSchema)`，帧 schema 记在路由的 `meta.frames` 上。
- 宿主错误按分类映射到 tRPC 错误：`invalid-params` → `BAD_REQUEST`、`not-found` → `NOT_FOUND`、`unsupported` → `METHOD_NOT_SUPPORTED`、`unauthorized` → `UNAUTHORIZED`、`busy` → `CONFLICT`、`internal` → `INTERNAL_SERVER_ERROR`。错误对象上 `message` 为宿主文案，`data.hostCode` 为宿主错误码，`data.hostCategory` 为分类，`data.hostDetails` 为附带的细节；路由名不存在时落为 `procedure-missing`，入参不符时为 `input-invalid`。
- `host.initialize` 返回 `protocolVersion: 1`、`procedures`（当前路由名称）、`modules`（`app.serviceNames`）、`versions`，以及声明了启动器模式时的 `launcher`。

## 限制

- `host.shutdown` 需要构造时传入 `requestShutdown`；未传入时该过程返回 `lifecycle-missing`（`This host does not support "host.shutdown": it was started without a lifecycle port, so the process cannot be stopped or upgraded`），此类 App 的生命周期由调用方管理。
- 监听地址不是 `127.0.0.1` 时不写 `run/token`，客户端需先用 `agents-host token create --note <设备名>` 生成令牌。
- 宿主仅提供明文 WebSocket，不提供 TLS（见[运行环境](../../host/reference.md)）。

## 与其他模块的关系

- [SDK](../reference.md)：嵌入宿主、装配顺序与客户端连接示例。
- [访问凭据（credentials）](credentials.md)：本机令牌与令牌校验由该插件提供，即 `requires` 中的依赖。
- [客户端与扩展](../reference.md)：`connectHost`、`client` 的类型、订阅写法与错误对象字段。
- [用户插件（user-plugins）](user-plugins.md)：`userPlugins.*` 路由由该插件提供，运行期安装的用户插件路由在下一次连接生效。
- [ACP（acp）](acp.md)、[升级（upgrades）](upgrades.md)：两者的路由同样经 `app.routes` 暴露。
- [运行环境](../../host/reference.md)：`run/` 下的发现文件、本机令牌与日志位置。

## 相关链接

- [SDK](../reference.md)
- [客户端与扩展](../reference.md)
- [运行环境](../../host/reference.md)
- [插件](index.md)
