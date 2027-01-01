---
title: agents-sdk 使用文档
description: "把 @ai-zen/agents-sdk 嵌入自有程序：App 装配、选装插件、内存存储、启停、插件入口与连接已有宿主"
locale: zh
---

# agents-sdk 使用文档

本页说明如何在自有程序中装配宿主侧能力：用 `App` 承载存储与服务、按需选装插件、替换为内存存储、启动与停止，以及如何连接一个已在运行的宿主。`App` 的参数、服务表、路由总览、导出面与错误码见 [agents-sdk API 参考](./reference.md)；每个内置插件的细节见[插件概览](./plugins/index.md)。

## 何时使用本包

`@ai-zen/agents-sdk` 是库，不是命令行程序：`agents-host` 是它装配出的可执行文件，您也可以用同一套装配方式构建自己的宿主、测试夹具或脚本。若只需要一个 Agent 循环、不需要会话与持久化，请使用 [agents-core](../core/guide.md)。

| 需求 | 做法 |
|---|---|
| 在进程内运行会话，不开放端口 | `new App({ paths })` + `app.start()` |
| 让终端或桌面客户端连接 | 追加 `TrpcPlugin` |
| 让编辑器按 ACP 接入 | 追加 `AcpPlugin` |
| 无文件、无数据库的测试 | 用内存存储替换预装插件 |

## 最小装配

```ts
import {
  App,
  BuiltinToolsPlugin,
  SkillsPlugin,
  TrpcPlugin,
  pathsFor,
} from "@ai-zen/agents-sdk";

// 预装插件（各域插件与存储、字节插件）由 App 默认提供：启动后即有会话、工作区、设置与模型目录。
const app = new App({ paths: pathsFor("./demo-data") });

app.use(new BuiltinToolsPlugin());
app.use(new SkillsPlugin());
app.use(new TrpcPlugin({ host: "127.0.0.1", port: 8790 }));

await app.start();
const { token } = app.credentials.create("demo");
console.log(token);
```

`node host.mjs` 会输出一个令牌并保持运行（打开的 socket 维持进程存活）；需要正常退出时调用 `await app.stop()`。

## 选装插件

`new App({ paths })` 只登记预装插件，因此存储、设置、助手定义、模型目录（`<数据根>/v2/models.json`）、会话、工作区、素材、表单、通知、检索与凭据在 `app.start()` 之后即可使用。其余能力由您 `app.use` 添加：

| 类别 | 插件 |
|---|---|
| 能力来源 | `BuiltinToolsPlugin`、`SkillsPlugin`、`UserToolsPlugin`、`McpPlugin`、`AsyncTasksPlugin`、`PeerSessionsPlugin` |
| 会话行为 | `HandoffPlugin`、`GuardPlugin`、`AutoRefreshPlugin`、`ScanGuardPlugin`、`UnknownToolHintPlugin`、`CrashPlugin` |
| 对外接口与进程 | `TrpcPlugin`、`AcpPlugin`、`UpgradesPlugin` |
| 数据根内的用户插件 | `UserPluginsPlugin`（安装后才扫描 `<数据根>/v2/plugins/`，并提供 `userPlugins.*` 路由） |

`app.use` 只在 `app.start()` 之前有效；`app.start()` 之后登记会被拒绝。同一 id 两次登记也会被拒绝，替换预装插件请改用 `AppDeps.without`（见下一节）。

## 内存存储

测试场景可以把存储与字节插件换成内存实现，从而不产生文件、数据库与端口：

```ts
import {
  App,
  MemoryBlobs,
  MemoryBlobsPlugin,
  MemoryStore,
  MemoryStorePlugin,
  pathsFor,
} from "@ai-zen/agents-sdk";

const app = new App({ paths: pathsFor("./test-data"), without: ["sqlite-store", "file-blobs"] });
app.use(new MemoryStorePlugin(new MemoryStore()));
app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
```

`without` 列出的是预装插件的 id，被排除的插件既不登记也不占用同名 id；其余预装服务（`app.sessions`、`app.workspaces`、`app.settings`、`app.credentials` 等）照常可用。`AppDeps.seed` 也可自行提供，默认是 `factoryDocuments()`（`models` / `settings` / `agents` / `mcp` 四份），在修改出厂端点、模型、默认值或助手定义后用于启动测试 App。

## 启动与停止

`app.start()` 依次获取数据根锁、写入默认助手定义、官方技能与用户级 `mcp.json`、按 `requires` 与登记顺序安装插件，然后推送启动通知；`app.stop()` 关闭所有运行中的会话、按安装逆序调用各插件的 `uninstall`，最后释放锁。同一数据根同时只允许一个 App，第二个实例会指明占用锁的进程号。`app.use` / `app.install` / `app.unuse` 的语义与失败情形见 [agents-sdk API 参考](./reference.md)。

## 编写插件

插件是对 `App` 的一组登记：服务字段、路由表、设置项、能力来源、管线钩子、事件、行扩展。`Plugin` 接口（`id`、`requires`、`needs`、`install`、`uninstall`）、装配顺序、内置插件清单与最小示例见[插件概览](./plugins/index.md)；挂在磁盘上、由 `UserPluginsPlugin` 加载的插件见[用户插件](./plugins/user-plugins.md)。

## 连接已有宿主

`@ai-zen/agents-sdk/server-client` 只封装 tRPC 未覆盖的本机功能（启动宿主、读取发现文件、令牌）：`connectHost(url, { token })` 返回的 `client` 就是 `TRPCClient<HostRouter>`，`socket` 需由调用方关闭。

```ts
import { pathsFor } from "@ai-zen/agents-sdk";
import { connectHost, localToken } from "@ai-zen/agents-sdk/server-client";

const paths = pathsFor("/home/you/.ai-zen");
const { client, socket } = await connectHost("ws://127.0.0.1:8790", {
  token: localToken(paths.tokenFile),
});

console.log((await client.session.list.query({})).sessions.length);
await socket.close();
```

本地令牌只在该数据根监听回环地址时写入 `run/token`；其他设备连接的宿主需用 `agents-host token create --note <名称>` 生成令牌。订阅支持 tRPC 的 observer 与 `for await` 两种写法，无参数的订阅（`session.watch`）传 `undefined`。

## 错误读取

调用失败时抛出 tRPC 的 `TRPCClientError`：`message` 为宿主按当前语言给出的文案，`error.data.hostCode` 是宿主错误码，`error.data.hostCategory` 是分类，`error.data.hostDetails` 是细节。`isTRPCClientError` 用于收窄类型；`instanceof` 判断依赖模块实例，安装了两份 `@trpc/client` 时请使用 SDK 转出的符号。错误分类与全部错误码见 [agents-sdk API 参考](./reference.md)。
