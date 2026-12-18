# AI-Zen Agents

一套跑在本机的 agent 宿主：**一个数据根、一台后台 App、一个 WebSocket**。会话、项目、消息、素材落在一个 SQLite 库里，终端与桌面客户端连上来读写；客户端断开、重启或被换掉都不丢历史。客户端在另一个仓（`ai-zen/cli`），这一仓只有内核、SDK 与宿主三件产品代码，外加一颗中继。

## 一、四个包

| 包 | 是什么 |
|---|---|
| `@ai-zen/agents-core` | **内核**：一个 agent 的全部行为（消息、工具、钩子、上下文）。不认识文件、存储、权限、配置 |
| `@ai-zen/agents-sdk` | **全部业务**：域（`settings` / `session` / `workspace` / `asset` / `credential` / `definition` / `form` / `models` / `notice` / `search` / `translator`）、行与活物、装配、插件、连接面 |
| `@ai-zen/agents-host` | **产品**：数据根、端口、插件清单、命令行、信号。命令行入口是 `agents-host` |
| `@ai-zen/agents-relay` | **中继**：给远程客户端接回来用的那一跳（`wss://`，回环才允许 `ws://`） |

依赖方向单向：`core` ← `sdk` ← `host`。sdk 的域代码在 `packages/sdk/src/modules/<域>/`，非域的壳与出口（`app` / `host` / `server` / `server-client` / `acp` / `store` / `factory` / `link` / `plugin` / `plugins`）留在 `packages/sdk/src/` 顶层。

## 二、装与跑

不用先装它：宿主是一个单文件命令行产物，`npx` 直接拉起。

```console
$ npx -y @ai-zen/agents-host@alpha serve
serving at ws://127.0.0.1:8790 (pid 41822, data root /home/you/.ai-zen)
logs: /home/you/.ai-zen/v2/logs/app.log
```

**`serve` 只是「确保这份数据根上的 App 在跑」然后退 0** —— 它不前台常驻：真干活的是它拉起来的那个后台进程（内部子命令 `agents-host app`，日志落 `<数据根>/v2/logs/app.log`）。所以再敲一次 `serve` 是安全的，它只会说同一台 App 已经在了。

**一个数据根只住一台 App**：起来那一步抢 `<数据根>/v2/run/app.lock`，抢不到就当场拒开、点名占着的那个 pid；陈旧锁留给下一个起来的 App 接管。发现文件是 `<数据根>/v2/run/host.json`，本机客户端读它找地址；本机实例另外写一份凭证到 `<数据根>/v2/run/token`。

数据根读 `AI_ZEN_DIR`（缺省 `~/.ai-zen`，`--ai-zen-dir` 写的就是同一个环境变量）。这一代写的东西全在 `<数据根>/v2/` 下：库、`settings.json`、`agents/*.json`、`memory/memory.md`、`run/`、`logs/`、`plugins/`。端口三档：旗标 → `run/host.json` → 8790；`--port 0` 让系统挑一个。`--public` 监听所有网口、不写凭据文件（连进来的设备各自发一串），`--relay` 把这一台注册到中继上。

| 子命令 | 干什么 |
|---|---|
| `serve` | 确保这份数据根上的 App 在跑，然后退 0 |
| `app` | App 本体（内部子命令，由 `serve` 拉起，不常手动敲） |
| `stop` | 关掉这份数据根上的 App |
| `send` | 往一段会话投一句话：`--session <id\|名字>`、`--priority <high\|low>`、`--source <标签>`、`--idempotency-key <键>`，`--` 之后是正文 |
| `acp` | 在这一根 stdio 上说 ACP（见下一节） |
| `token create\|list\|revoke` | 造 / 列 / 撤凭证；令牌只在 `create` 那一刻印一次，库里只留 SHA-256 |
| `version` | 印宿主版本 |
| `--help` | 每个子命令的都有一份 |

## 三、ACP 接编辑器

第三方编辑器（Zed 那一类）走的是另一套协议，不是我们的 tRPC：**`agents-host acp` 是一条 stdio ↔ App 的管子**。

```jsonc
// 编辑器里那一段命令，形状按各家编辑器的说法填
{ "command": "npx", "args": ["-y", "@ai-zen/agents-host@alpha", "acp"] }
```

它只是启动器加客户端：先确保这份数据根上的 App 在跑，再把这一根 stdio 上的 ACP 帧原样接到那台 App 已经开着的那扇门上 —— 下行走 `acp.attach`（App → 编辑器），上行走 `acp.frame`（编辑器 → App），两条凭同一串 `connectionId` 认作一条连接。一条连接一套 `AcpAgent`，两个编辑器接进同一份数据根就是同一台 App 上的两条连接，一条收场只拆它自己。

两条纪律：**stdout 只有 ACP 帧**（日志一律 stderr）；客户端那一侧不要继承宿主的 stdout。ACP 这一层不解析 tRPC、也不自己持有过程表，它调的是域自己那几格服务，所以两个出口交回的是同一句话、同一个码。

## 四、配置在哪儿

| 你要改的 | 在哪儿 |
|---|---|
| 偏好（语言、工具输出上限、自动起名的开关……） | `<数据根>/v2/settings.json`（JSONC），项目里那一层在 `<项目>/.ai-zen/settings.json` |
| 端点、文本模型、图片模型 | 库里的三组实体（出厂那几条在代码里，`packages/sdk/src/factory/`） |
| 助手定义 | `<数据根>/v2/agents/*.json`（每个项目也可以有自己的那一份） |
| MCP 服务器 | 五层文件，由近及远：项目 `.mcp.json` → `.ai-zen/mcp.json` → `.agents/mcp.json` → 数据根 `mcp.json` → `~/.agents/mcp.json` |
| 技能 | 四层目录，由近及远：项目 `.ai-zen/skills` → `.agents/skills` → 数据根 `skills` → `~/.agents/skills`，一个目录一份 `SKILL.md` |
| 记忆 | `<数据根>/v2/memory/memory.md`（一份，上限 4096 字符，只在新会话与交接时注入一次） |
| 凭证 | 不进设置文件；本机那一份在 `run/token`，其余走 `token` 子命令 |

**设置那一域（`app.settings`）**是一条登记表加两条过程：每个键登记「键 / 类型 / 默认 / 取值集合 / 一句人话 / 范围」，装哪一颗模块就有它那一格。两份文件按格合并（项目赢），**只写用户改过的值**，没有保存键、改下去就生效；不认识的键点名一次但不动它；文件坏了按默认跑并点名。线上读它 `settings.get`，改它 `settings.set`。

**模型那一域（`app.models`）**是十四只过程，名字不带 `config.` 前缀了：`models.endpoints.{list,create,update,delete}`、`models.text.{list,create,update,delete,reset}`、`models.image.{list,create,update,delete,reset}`。出厂端点上的模型由代码给（用户不能增改删），自建端点上的模型归用户；图片模型的归属记在行上的 `custom`。

**线上契约只有一张表**：核心过程表加模块登记的那几张（防护 1 / 交接 4 / MCP 3 / 升级 1），一份快照钉着它们（`packages/sdk/test/contract-freeze.json`），少名字、改形状、多名字三样都红。

## 五、测试怎么跑

```console
$ pnpm -r build          # core → sdk → host → relay 都编得过
$ pnpm --filter @ai-zen/agents-sdk test
$ pnpm test              # 根上那一份：先 build relay / sdk / host，再跑四包的用例
$ pnpm check:contract    # 五张表逐条与快照相同（core 68 / guard 1 / handoff 4 / mcp 3 / upgrades 1）
```

基线数字（本机 2 核）：`sdk` **71 文件 / 525 条 ≈ 19–20 s**；`core` 1 文件 / 1 条，不到 1 秒；`host` 与 `relay` 没有用例（`--passWithNoTests`）。`sdk` 的 `vitest.config.ts` 把文件级并行限在 `maxWorkers: 2`，所以**别同时跑两套 vitest**。

用例台面在 `packages/sdk/test/`（`bed.ts` 起一台真 App，`fixtures/` 是 MCP elicitation 那两个小服务器）；`test/e2e-relay.test.ts` 与 `test/e2e-acp.test.ts` 要 `packages/{relay,host}/dist` 已经 build 过，根 `pnpm test` 的 build 链会先把它们编出来。默认套件只收不依赖仓库外夹具、真实 API 或本机服务的用例。

## 六、设计文档从哪儿进

| 入口 | 是什么 |
|---|---|
| [`dev-docs/LEDGER.md`](dev-docs/LEDGER.md) | **文档地图**：哪份讲什么、哪些是现行口径、哪些只是历史。**从这里进** |
| [`dev-docs/TRD.md`](dev-docs/TRD.md) | 技术口径：分层、根上有什么、行与活物、装配、插件模型、线上契约、ACP 入口、设置、中转、记忆 |
| [`dev-docs/PRD.md`](dev-docs/PRD.md) | 产品需求的目录（正文在 `dev-docs/prd/`，先读 `00-frame.md`） |
| [`dev-docs/ledger/`](dev-docs/ledger/ACCEPTANCE.md) | 几本账：行为账（ACCEPTANCE）、口径账（CONFORMANCE）、待办（TODO）、契约差异、防御、问题、教训 |
| [`AGENTS.md`](AGENTS.md) | 在这个仓里干活的规约（怎么改、怎么验、什么不许做） |
| [`GRAVE.md`](GRAVE.md) | 上一轮（v3）终止的记账，以及从主线挪出来的历史 |

改完之后请照 [`AGENTS.md`](AGENTS.md) 那几条自检：`tsc` 0 error、`pnpm -r build`、`sdk` 全套绿、`pnpm check:contract` 五表照旧。

## 授权

MIT —— 见 [`LICENSE`](LICENSE)。
