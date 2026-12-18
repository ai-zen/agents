# 怎么开发这一仓

给要改这个仓的人：怎么搭、怎么验、东西在哪儿。只讲动手的事；「为什么这么分」在
[`TRD.md`](TRD.md)，文档地图在 [`LEDGER.md`](LEDGER.md)。

## 四个包

| 包 | 是什么 |
|---|---|
| `@ai-zen/agents-core` | 内核：一个 agent 的全部行为（消息、工具、钩子、上下文）。不认识文件、存储、权限、配置 |
| `@ai-zen/agents-sdk` | 全部业务：域、行与活物、装配、插件、连接面 |
| `@ai-zen/agents-host` | 产品：数据根、端口、插件清单、命令行、信号。入口是 `agents-host` |
| `@ai-zen/agents-relay` | 中继：`wss://`，回环才允许 `ws://` |

依赖方向单向：`core` ← `sdk` ← `host`。

`sdk` 的域代码在 `packages/sdk/src/modules/<域>/`（`asset` `config` `credential` `definition` `form`
`models` `notice` `search` `session` `settings` `translator` `workspace`）；不属任何域的壳与出口留在
`packages/sdk/src/` 顶层：`app` `host` `server` `server-client` `acp` `store` `factory` `link` `plugin`
`plugins`。`exports` 的 `./host` `./server` `./server-client` `./acp` 指着顶层那四个目录。

## 构建、测试

```console
$ pnpm -r build                                       # core → sdk → host → relay 都编得过
$ pnpm test                                           # 根上那一份：先 build relay / sdk / host，再跑四包的用例
$ pnpm --filter @ai-zen/agents-sdk test               # 只跑 sdk
$ pnpm --filter @ai-zen/agents-sdk exec tsc --noEmit -p tsconfig.test.json
$ pnpm check:contract                                 # 五张过程表逐条与快照相同
```

基线（本机 2 核）：`sdk` 71 文件 / 525 条 ≈ 19–20 s；`core` 1 文件 / 1 条；`host` 与 `relay` 没有用例
（`--passWithNoTests`）。`sdk` 的 `vitest.config.ts` 把文件级并行限在 `maxWorkers: 2` —— **别同时跑两套
vitest**。

用例台面在 `packages/sdk/test/`（`bed.ts` 起一台真 App，`fixtures/` 是 MCP elicitation 那两个小服务器）。
`test/e2e-relay.test.ts` 与 `test/e2e-acp.test.ts` 要 `packages/{relay,host}/dist` 已经 build 过（根
`pnpm test` 的 build 链会先把它们编出来）。默认套件只收不依赖仓库外夹具、真实 API 或本机服务的用例。

**线上契约只有一张表**：核心过程表加模块登记的那几张（防护 1 / 交接 4 / MCP 3 / 升级 1），一份快照钉着
它们（`packages/sdk/test/contract-freeze.json`）—— 少名字、改形状、多名字三样都红。

## 改完自检

`tsc` 0 error、`pnpm -r build`、`sdk` 全套绿、`pnpm check:contract` 五表照旧。工作规约见
[`../AGENTS.md`](../AGENTS.md)。
