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
`ports`、`AppLock`、`seed`、`generation`、`document`、`legacy`、`scope`、`services.ts`、`bootstrap.ts`、`Plugin.ts`，
`translator` 也留在这里：`app/translator/`），其余全在 `packages/sdk/src/plugins/<域或插件>/`：十个域全拆成了插件
（`asset` `agents` `search` `credentials` `form` `models` `notice` `session` `settings` `workspace`），
实现与插件同目录、`index.ts` 出 `<Xxx>Plugin`；tRPC 的路由也在插件那层（`plugins/trpc/`，按域一份路由表），
`acp` 在 `plugins/acp/`；发现并加载数据根用户插件那颗也是插件（`plugins/user-plugins/`，`UserPluginsPlugin`）。插件分两档：预装（`App` 默认就装，`builtinPlugins()`：上述十颗加 `sqlite-store`
与 `file-blobs`；那张表在 `packages/sdk/src/presets.ts`，不在 `app/` 里）与可选（显式 `app.use`）；换存储用
`AppDeps.without: ["sqlite-store", "file-blobs"]`。不属任何域的壳还有 `server-client`、`store`、`factory`。
`exports` 只有 `./server-client` 一个子路径，指着顶层那个目录；其余全在主入口。

## 构建、测试

```console
$ pnpm build                                          # 根上的 pnpm -r build：core → relay → sdk → host，拓扑序
$ pnpm test                                           # 根上的 pnpm build && pnpm -r test：先全编，再跑有 test 的包
$ pnpm --filter @ai-zen/agents-sdk test               # 只跑 sdk
$ pnpm --filter @ai-zen/agents-sdk exec tsc --noEmit -p tsconfig.test.json
```

其它常用脚本（`package.json`）：

```console
$ pnpm dev            # 编 host 依赖链后 node packages/host/dist/cli.js serve，本机起一台宿主
$ pnpm format         # prettier --write（ignore 走 .prettierignore）
$ pnpm scan:secrets   # scripts/scan-secrets.mjs；pre-commit 钩子（.githooks/）也扫
$ pnpm --filter @ai-zen/agents-sdk run guard:i18n   # i18n 守卫（裸中文、zh 词典缺译与占位符）
```

sdk 还有两档测试：`pnpm --filter @ai-zen/agents-sdk test:e2e`（`vitest.e2e.config.ts`，只跑 `test/e2e-*.test.ts`）
与 `test:all`（默认套件 + 构建 + e2e 再跑一遍）。`core` / `relay` 的 `test` 带 `--passWithNoTests`；
`host` 没有用例，也没有 `test` 脚本（`pnpm -r test` 跑的是 core / relay / sdk 三包）。host 的 `build` 是
`tsc -p tsconfig.build.json && rolldown -c rolldown.config.mjs`（先编类型再打包）。

基线（本机 2 核）：`sdk` 83 个测试文件（`src` 里 81 个 + `test/e2e-*` 2 个）；`core` 3 个；`relay` 2 个。
用例条数与墙钟随改动浮动，跑之前以当次实测为准。`sdk` 的两个 vitest 配置都是 `isolate: false`、
文件级并行限在 `maxWorkers: 2` —— **别同时跑两套 vitest**，e2e 那档也要等默认套件跑完。两个配置都会
先读 `packages/sdk/.env.local`（`dotenv`），本机服务的地址与密钥放那里。客户端那一仓（`ai-zen/cli`）
的基线另见它自己的文档。

用例台面在 `packages/sdk/test/`（`bed.ts` 起一台内存 store 的真 `App`，`fixtures/` 是 MCP elicitation
那两个小服务器与 `tool-definitions.json`（`unknown-tool-hint` 的工具定义快照））。`test/e2e-relay.test.ts` 与 `test/e2e-acp.test.ts` 也在默认套件里（`vitest.config.ts`
的 include 列着它们），要 `packages/{relay,host}/dist` 已经 build 过（根 `pnpm test` 的 `pnpm -r build` 先把
它们编出来）；其余用例不需要仓库外的夹具、真实 API 或本机服务。

## 东西在哪儿

| 要动什么 | 在哪儿 |
|---|---|
| 一把内置工具、命令运行与输出护栏 | `packages/sdk/src/plugins/builtin-tools/`（`ExecTool.ts`、`commandRun.ts`、`outputGuard.ts`…） |
| 一条 tRPC 路由 | `packages/sdk/src/plugins/trpc/routes/<域>.ts`，由该域插件的 `install` 推进 `app.routes`；宿主自己的在 `routes/host.ts` |
| 一个域服务 / 行 schema | `packages/sdk/src/plugins/<域>/`（`Xxx.ts` 服务、`records.ts` 出参 schema、`index.ts` 插件类） |
| 出厂数据（端点、模型、助手、MCP、设置默认） | 端点与文本/图片模型目录在 `packages/sdk/src/factory/catalog.ts`（`FACTORY_MODELS`）；助手定义、设置默认与 MCP 默认在 `factory/index.ts`；官方技能在 `factory/officialSkills.ts` |
| 出厂设置格 | `packages/sdk/src/plugins/settings/core.ts` |
| 交接 / 防护阈值 | `packages/sdk/src/plugins/handoff/cells.ts`（`DEFAULT_HANDOFF_LINE`）、`guard/cells.ts`（`DEFAULT_GUARD_LINE`） |
| 存储表与迁移 | `packages/sdk/src/plugins/sqlite-store/`（`schema.ts` 建表 SQL 与版本常量、`open.ts` 打开 / 归档 / 迁移决策、`migrate.ts` 逐级迁移、`workerBootstrap.ts` 测试直跑 TS 源码用的 worker 引导脚本、`app/legacy.ts` 旧字段改名表） |
| 运行期路径 | `packages/sdk/src/app/paths.ts` |
| 宿主命令 | `packages/host/src/cli.ts`（入口与分派）、`packages/host/src/cli/`（`options.ts` 解析与 usage，`serve.ts` / `send.ts` / `token.ts` / `acp.ts` / `stop.ts` 各子命令）、`index.ts`（产品插件清单） |
| 中继协议 | `packages/relay/src/protocol.ts`（zod）、`Relay.ts`（服务器）、`Online.ts`（在线状态与同 id 顶替） |

## 加一颗插件

1. 建目录 `packages/sdk/src/plugins/<id>/`：服务与来源写进去，`index.ts` 出 `<Xxx>Plugin implements Plugin`（`id`、可选 `requires` / `needs`、`install(app)`、可选 `uninstall(app)`）。
2. `install` 里做全部登记：服务赋值、`app.routes.push(...)`、`app.settings.register(...)`、`app.sources.register(...)`、`rows.claim`、`app.translator.register`——这些都记在安装作用域里，失败一起撤回。
3. 要预装就进 `packages/sdk/src/presets.ts` 的 `builtinPlugins()`；要随产品走就在 `packages/host/src/index.ts` 的 `PRODUCT_PLUGINS` 里 `app.use`（依赖别人的排后面）。
4. 路由的 zod schema 写在插件的 `records.ts`，路由表 import 它；手写的第二条 schema 不要有。

## 改完自检

`tsc` 0 error、`pnpm build`、`sdk` 全套绿；动了文案顺带跑 `pnpm --filter @ai-zen/agents-sdk run guard:i18n`。工作规约见
[`../AGENTS.md`](../AGENTS.md)。
