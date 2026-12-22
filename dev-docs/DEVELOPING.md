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

`sdk` 的域代码在 `packages/sdk/src/modules/<域>/`（`asset` `config` `credential` `definition` `form`
`models` `notice` `search` `session` `settings` `translator` `workspace`；`credential` 与 `search` 两个目录里只留
`local.ts` / `records.ts` / `text.ts` 这些纯函数与表结构，服务本身 `Credentials` / `Search` 在 `plugins/` 里）；插件在
`packages/sdk/src/plugins/<插件>/`（tRPC 的路由也在插件那层：`plugins/trpc/`，按域一份路由表；`acp` 在
`plugins/acp/`）；不属任何域的壳留在 `packages/sdk/src/` 顶层：`app` `server-client`
`store` `factory` `plugin`。`exports` 只有 `./server-client` 一个子路径，指着顶层那个目录；其余全在
主入口。

## 构建、测试

```console
$ pnpm -r build                                       # core → sdk → host → relay 都编得过
$ pnpm test                                           # 根上那个脚本：先 build relay / sdk / host，再跑四包的用例
$ pnpm --filter @ai-zen/agents-sdk test               # 只跑 sdk
$ pnpm --filter @ai-zen/agents-sdk exec tsc --noEmit -p tsconfig.test.json
```

基线（本机 2 核）：`sdk` 70 文件 / 551 条 ≈ 17–22 s；`core` 1 文件 / 1 条；`relay` 2 文件 / 6 条；
`host` 没有用例（`--passWithNoTests`）。`sdk` 的 `vitest.config.ts` 把文件级并行限在 `maxWorkers: 2`
—— **别同时跑两套 vitest**。客户端那一仓（`ai-zen/cli`）的基线是 73 文件 / 1385 条，另 e2e 11 条。

用例台面在 `packages/sdk/test/`（`bed.ts` 起一台内存 store 的真 `App`，`fixtures/` 是 MCP elicitation
那两个小服务器）。`test/e2e-relay.test.ts` 与 `test/e2e-acp.test.ts` 也在默认套件里（`vitest.config.ts`
的 include 列着它们），要 `packages/{relay,host}/dist` 已经 build 过（根 `pnpm test` 的 build 链会先把
它们编出来）；其余用例不需要仓库外的夹具、真实 API 或本机服务。

## 改完自检

`tsc` 0 error、`pnpm -r build`、`sdk` 全套绿。工作规约见
[`../AGENTS.md`](../AGENTS.md)。
