# 怎么开发这一仓

给要改这个仓的人：怎么搭、怎么验、东西在哪儿。只讲动手的事；「为什么这么分」在
[`TRD.md`](TRD.md)，文档地图在 [`LEDGER.md`](LEDGER.md)。

## 四个包

| 包 | 是什么 |
|---|---|
| `@ai-zen/agents-core` | 内核：一个 agent 的全部行为（消息、工具、钩子、上下文）。不认识文件、存储、权限、配置 |
| `@ai-zen/agents-sdk` | 全部业务：域、行与活物、装配、插件（`trpc` / `acp` 也是插件） |
| `@ai-zen/agents-host` | 产品：命令行、数据根、插件清单、后台 App |
| `@ai-zen/agents-relay` | 中继：`wss://`，回环才允许 `ws://` |

依赖方向单向：`core` ← `sdk` ← `host`。

`sdk` 的代码只有两档：壳在 `packages/sdk/src/app/`（`App`、`Events`、`Rows`、`Pipelines`、`errors`、`paths`、
`ports`、`AppLock`、`seed`、`generation`、`document`、`scope`、`services.ts`、`presets.ts`、`Plugin.ts`，`translator` 也留在这里：
`app/translator/`），其余全在 `packages/sdk/src/plugins/<域或插件>/`：十一个域全拆成了插件
（`asset` `config` `definitions` `search` `credentials` `form` `models` `notice` `session` `settings` `workspace`），
实现与插件同目录、`index.ts` 出 `<Xxx>Plugin`；tRPC 的路由也在插件那层（`plugins/trpc/`，按域一份路由表），
`acp` 在 `plugins/acp/`；发现并加载数据根用户插件那颗也是插件（`plugins/user-plugins/`，`UserPluginsPlugin`）。插件分两档：预装（`App` 默认就装，`builtinPlugins()`：上述十一颗加 `sqlite-store`
与 `file-blobs`）与可选（显式 `app.use`）；换存储用 `AppDeps.without: ["sqlite-store", "file-blobs"]`。
不属任何域的壳还有 `server-client`、`store`、`factory`。`exports` 只有 `./server-client` 一个子路径，
指着顶层那个目录；其余全在主入口。

## 构建、测试

```console
$ pnpm build                                          # 根上的 pnpm -r build：core → relay → sdk → host，拓扑序
$ pnpm test                                           # 根上的 pnpm build && pnpm -r test：先全编，再跑有 test 的包
$ pnpm --filter @ai-zen/agents-sdk test               # 只跑 sdk
$ pnpm --filter @ai-zen/agents-sdk exec tsc --noEmit -p tsconfig.test.json
```

基线（本机 2 核）：`sdk` 71 文件 / 565 条 ≈ 17–22 s；`core` 1 文件 / 1 条；`relay` 2 文件 / 6 条；
`host` 没有用例，也没有 `test` 脚本（`pnpm -r test` 跑的是 core / relay / sdk 三包）。`sdk` 的 `vitest.config.ts`
把文件级并行限在 `maxWorkers: 2` —— **别同时跑两套 vitest**。客户端那一仓（`ai-zen/cli`）的基线是 73 文件 /
1385 条，另 e2e 11 条。

用例台面在 `packages/sdk/test/`（`bed.ts` 起一台内存 store 的真 `App`，`fixtures/` 是 MCP elicitation
那两个小服务器）。`test/e2e-relay.test.ts` 与 `test/e2e-acp.test.ts` 也在默认套件里（`vitest.config.ts`
的 include 列着它们），要 `packages/{relay,host}/dist` 已经 build 过（根 `pnpm test` 的 `pnpm -r build` 先把
它们编出来）；其余用例不需要仓库外的夹具、真实 API 或本机服务。

## 改完自检

`tsc` 0 error、`pnpm build`、`sdk` 全套绿。工作规约见
[`../AGENTS.md`](../AGENTS.md)。
