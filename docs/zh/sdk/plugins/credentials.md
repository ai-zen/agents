# 访问凭据插件（credentials）

`credentials` 插件提供 `app.credentials`：创建、列出、撤销与校验访问令牌，并挂出 `credentials.create`、`credentials.list` 与 `credentials.revoke`。它预装于 `App`；`hostProcedure` 的令牌校验与 `trpc` 的本机令牌都依赖该服务。

## 提供内容

| 项 | 内容 |
|---|---|
| 导出 | 包根导出 `CredentialsPlugin`、`Credentials`、`ensureLocalToken`、`localToken` 与类型 `CredentialRow`；插件目录内另导出类型 `CredentialsDeps`，记录结构 `credentialRowSchema` 定义在其中的 `records.ts` |
| 插件 id | `credentials` |
| 服务字段 | `app.credentials`（`Credentials`） |
| 路由 | `credentials.create`、`credentials.list`、`credentials.revoke` |
| 库表 | `credentials`（`id`、`payload`，生成列 `digest`、`created_at`，`digest` 索引） |
| 数据文件 | 本机令牌 `<数据根>/v2/run/token`（权限 `0600`，单行） |
| 设置项 | 不登记字段 |

`install` 创建 `Credentials` 实例并挂到 `app.credentials`，并把 `credentialsRoutes` 加入 `app.routes`。

## 凭据记录

| 字段 | 含义 |
|---|---|
| `id` | 凭据 id |
| `digest` | 令牌的 SHA-256 摘要（十六进制）；明文不保存 |
| `note` | 说明：`token create --note` 的值，本机令牌为 `local` |
| `created_at` | 毫秒时间戳 |
| `revoked_at` | 撤销时间，未撤销时为 `null` |

## 管理路由

| 路由 | 入参 | 返回 |
|---|---|---|
| `credentials.create` | `{ note }` | `{ credential, token }`；`token` 明文仅此一次返回，记录中只有摘要 |
| `credentials.list` | 无 | `{ credentials }`（全部凭据记录，按 `created_at` 倒序、`id` 排序） |
| `credentials.revoke` | `{ credential_id }` | `{ credential }`：返回撤销后的记录；`revoked_at` 为撤销时间（已撤销的保留首次时间，因此可区分是否已撤销）；id 不存在返回 `credential-missing` |

这三条路由与 `agents-host token create / list / revoke` 走同一套 `Credentials` 方法，区别只是路由要求宿主正在运行并由客户端连上，而 CLI 子命令直接打开该数据根的数据库。

## 服务方法

| 方法 | 作用 |
|---|---|
| `create(note)` | 生成一条凭据并返回 `{ credential, token }`；令牌为 32 字节随机数的 base64url 编码，只在此时可见 |
| `list()` | 列出全部凭据，按 `created_at` 倒序、`id` 排序 |
| `revoke(id)` | 撤销一条凭据；id 不存在时返回 `undefined`；已撤销的凭据保留首次撤销时间，`alreadyRevoked` 为 `true` |
| `verify(token)` | 按摘要查找凭据；不存在或已撤销时返回 `undefined` |

## 令牌的使用

- 客户端连接 `TrpcPlugin` 的 WebSocket 时在握手中携带 `token`，每条 `hostProcedure` 都经 `app.credentials.verify(token)` 校验：缺少令牌、令牌不属于该数据根或已撤销时返回 `unauthorized`，文案为 `invalid host access token`。
- 本机令牌：`TrpcServe` 在监听回环地址（`LOOPBACK_ADDRESS`，即 `127.0.0.1`）时先调用 `ensureLocalToken(app.credentials, paths.tokenFile)` 写入 `run/token`，再绑定端口。文件中的令牌仍能通过校验时保留原文件；否则新建一条 `note` 为 `local` 的凭据并覆写文件，因此库中已撤销的令牌不再交付。
- 其他设备：使用 `agents-host token create --note <说明>` 生成，明文只在创建时输出一次。
- 管理命令直接打开该数据根的数据库，不需要宿主处于运行状态：`agents-host token create --note <说明>`、`token list`、`token revoke <id>`，输出格式见[运行环境](../../host/reference.md)。

## 依赖与限制

- `TrpcPlugin` 声明 `requires: ["credentials"]`：未登记本插件时 `app.start()` 不会安装 `trpc`；`trpc` 已安装时 `app.unuse("credentials")` 以 `plugin-in-use` 被拒绝。其他内置插件没有通过 `requires` 依赖本插件。
- 令牌没有有效期、作用域与配额：一条令牌可调用全部 `hostProcedure`，撤销是唯一的失效方式。`note` 不参与校验，可以为空字符串。
- 明文只在创建时返回一次；数据库中只有摘要，`list()` 与 `revoke()` 返回的记录都不含令牌。

## 卸载

插件未定义 `uninstall`：`app.unuse("credentials")` 与 `app.stop()` 移除 `credentials.*` 路由与 `app.credentials` 字段，已写入的凭据与 `run/token` 保持不变。`trpc` 通过 `requires` 依赖本插件，因此 `trpc` 仍在运行时该卸载以 `plugin-in-use` 被拒绝；令牌校验（`hostProcedure`）同样依赖该服务。

## 相关链接

- [插件](index.md)：插件接口与装配顺序
- [运行环境](../../host/reference.md)：`run/token` 与 `token` 子命令的输出
- [设置](../../host/guide/settings.md)：凭据与密钥的存放位置
- [SDK](../reference.md)：`TrpcPlugin`、`hostProcedure` 与令牌校验
- [客户端与扩展](../reference.md)：`connectHost` 与令牌文件读取
- [SQLite 存储](sqlite-store.md)：`credentials` 表
