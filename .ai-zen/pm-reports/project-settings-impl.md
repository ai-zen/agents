# 项目级 `settings.json`（TODO 第一节第 14 条）· 实现回报

口径：`.ai-zen/pm-reports/project-settings-plan.md`（六格裁定 ＋ 要做的 ＋ 判据 ＋ 边界）。**两处靠 SDK 这一侧收住、
没动 `cli` 一格**（见第五节第 1 条）。文书改口（`prd/14-settings.md`「只有一层」、`TRD.md` §18.6）**我没碰**，按规矩留给 PM。

## 一、六格各自落在哪

| 格 | 裁定 | 落点 |
|---|---|---|
| 1 放哪儿 / 几层 | 两层：`<项目>/.ai-zen/settings.json`（与 MCP 的 `workspaceAiZen` 同目录）＋ 数据根那一份 | `settings/file.ts` 新 `projectSettingsFile(cwd)`；`Settings` 里一个数据根层 ＋ 一张按目录的 `Layer` 表（`settings/Settings.ts` 的 `Layer`） |
| 2 谁赢 | 项目赢、**按格**：项目有那一格就它、否则数据根那一份、否则登记里的默认 | `Settings.valueOf(key, project)`（`Settings.ts:549`） |
| 3 哪几格可被覆盖 | 全部（不做白名单） | 同上 —— 没有第二张表，登记里的每一格都走同一条合并 |
| 4 坏文件 | 那一层一格都不生效（照数据根那一份跑）、点名哪个文件错在哪、文件不动、该层写口拒写（同一句） | `Layer.load` / `Layer.markBroken` / `Layer.store`（`Settings.ts`）；写口那两句就是今天对坏 `settings.json` 的 `config-unreadable` |
| 5 写口 | `settings.get` 入参多可选 `workspaceId`、出参每行多 `layer`；`settings.set` 入参多可选 `layer`（缺省 `user`）与 `workspaceId`（`layer: "workspace"` 时必给，不给 `invalid-params`） | `settings/procedures.ts`；`Settings.forWorkspace` / `forCwd` / `scoped` ＋ `SettingsScope.write/reset` |
| 6 生效时机 | 带 `workspaceId` 的过程用那一层；会话 / 工具 / 插件用**这一段会话所属那个项目**那一层；没有项目语境的用数据根那一份 | 见下面第二节（逐处点清） |

**路径**：项目那一份走 `workspaces` 的 `cwd` —— `App` 构造 `Settings` 时多交一格 `(workspaceId) => this.workspaces.row(workspaceId)?.cwd`（`app/App.ts:391`）。
认不出的项目 id → `not-found` / `workspace-missing`（`forWorkspace`）。

**`layer` 那一格**：`"workspace"`（项目那一份有这一格）/ `"user"`（数据根那一份有）/ `"default"`（两份都没有，值是登记里那个默认）。
另有 `SettingLayer` 类型与 `SettingRowWithLayer`（见第五节第 1 条）。

## 二、谁在读 `app.settings`：逐处点清（今天全部到位）

| 读口 | 处境 | 现在读哪一层 |
|---|---|---|
| `settings.get` / `settings.set` | 入参带 `workspaceId` | `forWorkspace(workspaceId)`（每一次都现读那一份文件） |
| `settings.get` / `settings.set`（不给 `workspaceId`） | 没有项目语境 | 数据根那一层 |
| `Sessions.bootstrap`（唤醒） | `row.workspaceId` | 先 `forWorkspace` 现读一遍；`pickModel` 的第三级（`defaultModel`）带那份 scope |
| `Session` 构造（中断策略三项） | 这一段会话的 `cwd` | `scoped({ cwd })` —— bootstrap 刚读过的那一层 |
| `Sessions.create` → `agentOf`（`defaultAgent`）＋ `pickModel`（`defaultModel`） | `input.workspaceId` | 同上一层的缓存；`session.create` 过程与 `openPeerSession` 两处先 `await forWorkspace`（建行是同步的，读盘不是） |
| `Sessions.applyInterruptStrategies` | 逐段会话 | 每段按**它自己那个项目** `forWorkspace` 现读 |
| `Sessions.reassemble` / `diagnostics` | `row.workspaceId` | 先 `forWorkspace` 再装配（重装出来的工具按新那一份取上限） |
| `plugins/auto-refresh` 的档位读口 | 派发那一刻的 `ctx.agent.sessionId` → 那一行的 `workspaceId` | 每一趟派发 `forWorkspace` 现读（一个项目写 `off`，另一个项目不跟着换） |
| `plugins/builtin-tools`：`ExecTool` / `ReadTool` / `InspectFileTool` / `GenerateImageTool`（`maxToolOutput`、`defaultImageModel`） | `ctx.cwd`（调用那一刻） | `scoped({ cwd })` |
| `plugins/mcp/mcpTools.ts` 的输出保护 | `ctx.cwd` | `mediaOf` 里取 `scoped({ cwd }).maxToolOutput`，随 `MediaContext.limit` 走 |
| `plugins/async-tasks/AsyncTasks.ts`（结果折正文时的上限） | 启这一条时的 `cwd` | `scoped({ cwd })` |
| `plugins/subagents/SubAgentTool.ts`、`plugins/skills/CallSkillSubAgentTool.ts`（中断策略） | `ctx.cwd` | `scoped({ cwd })` |
| `session/title.ts`（`autoTitle` / `namingModel` ＋ `resolveModel` 的第三级） | `row.workspaceId` | `scoped({ workspaceId })` |
| `session/oneShot.ts`（`runOneShot`：策略 ＋ 模型第三级） | 这一次的 `cwd`（没有项目行） | `forCwd(cwd)` |
| `asset/procedures.ts` 的 `endpointOfSession`（第三级解析） | `row.workspaceId` | `scoped({ workspaceId })` |
| `models/catalog.ts` 的 `catalogDocument` / `writeCatalog`、`definition/procedures.ts` 删定义时清 `defaultAgent`、`app/i18n/Translations.ts` 的 `language`、`App.start()` 那一趟全局读 | **没有项目语境** | 数据根那一层（不动） |

**读盘的时机（写在这里免得下一笔以为漏了）**：数据根那一份照旧只在 `App.start()` 与写入之后读（§18.3）；**项目那一份**
在「会话唤醒 / 重装 / 诊断 / `session.create` / `openPeerSession` / `settings.get` / `settings.set` / 自动刷新派发」这几处现读一遍，
其余热路径（一次工具调用、一次子代理派活）用**已经读过的那一份**（`Settings.scoped`）—— 盘上被手改的一份要到上面那几处之一才进来，
与数据根那一份「不自己进来」是同一条口径。项目被删掉那一刻把那一层的缓存摘掉（`Workspaces.remove` → `Settings.forgetProject`；
盘上的文件一个字节不动）。

**未知键 / 坏值按文件各点名一次**：一层一本账（`Layer` 里的 `unknownWarned` / `badWarned` / `troubleSaid`），
所以同一个键被两份文件写着会各说一次（各带自己那条路径）；坏文件那一句同一个文件同一个错只说一次（项目那一份每唤醒一次读一遍，不刷屏）。

## 三、契约 diff（判据 2）

先删快照里 `core/settings.get` / `core/settings.set` 两条（那一次删除在 `git diff` 里看得见），再 `node scripts/contract-freeze.mjs --write`。
`--write` 当时打印的：

```
ok   契约快照写下来了：多了 2 个名字（core 66 / guard 1 / handoff 4 / mcp 3 / upgrades 1）
       added   core/settings.get
               入参  optional<object{workspaceId?:string}>
               出参  object{settings:array<object{choices?:enum(agents|imageModels|models),default:unknown,key:string,label:string,layer:enum(default|user|workspace),range?:object{max?:number,min?:number},type:enum(boolean|number|string),value:unknown,values?:array<string>}>}
               动词  query
       added   core/settings.set
               入参  object{key:string,layer?:enum(user|workspace),value:unknown[custom],workspaceId?:string}
               出参  object{settings:array<object{choices?:enum(agents|imageModels|models),default:unknown,key:string,label:string,layer:enum(default|user|workspace),range?:object{max?:number,min?:number},type:enum(boolean|number|string),value:unknown,values?:array<string>}>}
               动词  mutation
```

落进 `packages/sdk/test/contract-freeze.json` 的 diff **只有那两条的入参 / 出参四行**（`git diff -- packages/sdk/test/contract-freeze.json` 是 `4 insertions(+), 4 deletions(-)`）：

```diff
       "settings.get": {
         "kind": "query",
-        "input": "void",
-        "output": "object{settings:array<object{choices?:enum(agents|imageModels|models),default:unknown,key:string,label:string,range?:object{max?:number,min?:number},type:enum(boolean|number|string),value:unknown,values?:array<string>}>}"
+        "input": "optional<object{workspaceId?:string}>",
+        "output": "object{settings:array<object{choices?:enum(agents|imageModels|models),default:unknown,key:string,label:string,layer:enum(default|user|workspace),range?:object{max?:number,min?:number},type:enum(boolean|number|string),value:unknown,values?:array<string>}>}"
       },
       "settings.set": {
         "kind": "mutation",
-        "input": "object{key:string,value:unknown[custom]}",
-        "output": "object{settings:array<object{…同上那一行…}>}"
+        "input": "object{key:string,layer?:enum(user|workspace),value:unknown[custom],workspaceId?:string}",
+        "output": "object{settings:array<object{…同上那一行…}>}"
       },
```

**其余 65 条一字未动**：`node scripts/contract-freeze.mjs` 收尾读数是 `ok 契约快照：五张表逐条相同（core 66 / guard 1 / handoff 4 / mcp 3 / upgrades 1）`。

## 四、判据读数

1. `pnpm test` → **EXIT 0**：core 1 文件 / 1 条；relay 2 文件 / 6 条；sdk **55 文件 / 283 条**（多出来的 8 条就是这一笔的六条判据 ＋ 两条附带的）；
   host 无用例文件（`--passWithNoTests`）。里面那三处 `tsc --noEmit -p tsconfig.test.json` 都过。
   **根目录没有 `tsconfig.test.json`**（那一份在各包里）：单独跑 `npx tsc --noEmit -p packages/sdk/tsconfig.test.json` → **EXIT 0**。
2. `node scripts/contract-freeze.mjs` → **EXIT 0**，读数见上。
3. `cd cli && pnpm test:all` → **EXIT 0**（pretest 的 `tsc`、`format:check`、单测 **76 文件 / 1379 条**、`build`、`check:imports`、e2e **1 文件 / 10 条** 全绿）；`cli` 那一仓 `git status` 干净（**一个字没动**）。
   `node scripts/vslice.mjs` → `all twenty-four checks passed`；`node scripts/acp-smoke.mjs` → `all eleven steps passed`。
   顺手跑的另外三把：`scripts/send-smoke.mjs` `all checks passed`；`scripts/plugin-probe.mjs` `all 15 checks passed`。
4. **六条用例都在 `pnpm test` 里且绿**（`packages/sdk/src/settings/project-settings.test.ts`，8 条）：
   ① 同一台宿主两个项目：A 项目改 `maxToolOutput` 不影响 B；B 那一份文件**根本没被建出来**（`readFile` ENOENT）；
   ② 项目值 → `layer: "workspace"`、数据根值 → `"user"`、默认 → `"default"`；同名的格项目压过数据根；不给 `workspaceId` 的表里一格都不是 `workspace`；
   ③ 项目层坏文件：那一层一格都不生效（照数据根那一份跑）、点名**项目那一条路径**与 `line 3`、数据根那一份一条错都没有、文件逐字节不变、
   `settings.set{layer:"workspace"}` 拒（`invalid-params` / `config-unreadable`，句子与那条错同一句）、重读不重复说；
   ④ 同一个未知键被两份文件写着：**各点名一次**（各带自己那条路径）＋ 重读不再说 ＋ 两份文件都还在原地；
   ⑤ `settings.set{layer:"workspace"}` 只动项目那一份（**数据根那一份逐字节不变**，含注释与尾逗号）；`null` 只从项目那一份删；缺省 `layer` 写的是数据根那一份、项目那一份一个字节不改；
   ⑥ 真读口：同一台宿主两个项目各唤醒一段会话 —— 项目 A 的 `abortedMessageStrategy` 是 `drop`、项目 B 是 `keep`（出厂值）；
   用装配出来的那把 `exec` 跑同一条命令（300 字符）：A 项目的输出被 `maxToolOutput: 100` 拦下（`outputTooLarge` / `exceeds the limit of 100 characters`），
   B 项目放行（正文里 300 个 `x` 都在）。
   附带两条：`settings.get` 给一个库里没有的 `workspaceId` → `not-found` / `workspace-missing`；
   `settings.set{layer:"workspace"}` 不给 `workspaceId` → `invalid-params` / `input-invalid`，盘上一格都没写。
   **动过的两条既有断言**：`settings/Settings.test.ts` 与 `settings/acceptance.test.ts` 里那两处 `rows()` 的 `toEqual` 多了 `layer` 那一格（形状变了，期望跟着变），别的既有断言一条没改。

## 五、撞到的两难（要 PM 看的两件）

1. **`cli` 与 SDK 是**类型**耦合的：光加格子就会把 `cli` 的 `tsc` 打红，于是我改了 SDK 这一侧两处类型，`cli` 一个字没动。**
   施工单要的三格加了之后，`cli` 的 `pretest`（`tsc --noEmit -p tsconfig.test.json`）报 13 条，全落在两件事上：
   - `settings.get` 的入参从 `z.void()` 变成「可选对象」之后 `CallersOf` 推出来的调用口是 `(input: {...} | undefined) => …`，
     而 `cli` 那一侧写的是 `query(): Promise<…>`（一个参数都不传）——「必给一个参数」的类型与「一个都不传的调用方」编不过。
     **收法（`link/Procedures.ts` 的 `UnaryHand`）**：入参那一格收得下 `undefined` 的时候参数写成可选（`input?: …`）。这不是放宽判据 ——
     「不传」与「传 `undefined`」在 schema 上本来就是同一件事，原来的写法把一个合法调用判成了错的。
   - `cli` 从 SDK import 的 `SettingRow` 被它自己的用例台面按**旧那几格**造字面量，给这一份添一个必给的 `layer` 就会红。
     **收法（`settings/Settings.ts`）**：分成两份 —— `SettingRow`（原来的那几格，`cli` 认的就是它）与 `SettingRowWithLayer extends SettingRow`
     （多一格必给的 `layer`，**线上交回的每一行都是它**，zod schema 里 `layer` 是必给）。两处都写了注释说清为什么分两份。
   —— 要不要把 `layer` 合回一份（`SettingRow` 带必给的 `layer`）、让 `cli` 那一仓跟一笔改 4 处字面量，请 PM 定；**这一笔按「`cli` 不动」收的**。
2. **`language` 那一格项目能覆盖，但今天没有项目语境的读者**：读它的是 `app/translator`（整台宿主一句语言，通知、过程错误句都从它来），
   那里没有会话 / 项目上下文，按施工单第 6 格读的是数据根那一份。也就是说：项目那一份写 `language: "zh"`，`settings.get` 会老老实实报
   `layer: "workspace"`、值也是 `"zh"`，但宿主说出来的话还是数据根那一份的语言。要按项目说语言是一个更大的改动（`translator` 要按会话分岔），
   这一笔没做 —— 请 PM 定要不要另立一条。
3. **项目那一份里指着已删实体的默认项没人清**：`models.*` 删模型时清 `defaultModel` / `namingModel`（`models/catalog.ts` 的 `writeCatalog`）、
   删定义时清 `defaultAgent`（`definition/procedures.ts`），两处都只写数据根那一份（它们没有项目语境，而「写口只碰目标那一层」是这一笔的边界）。
   项目那一份里那个指向会留着 → 那一个项目下一次唤醒按 `model-missing` 拒、`Sessions.agentOf` 退回占位 id 并记一行日志（说得清是哪一格）。
   要不要在删实体时顺手清各项目那一份，请 PM 定（那要破「不碰项目那一份」这条边界）。
4. **`scripts/core-tools.mjs` 今天是红的，且不是这一笔带红的**：`FAIL the run did not finish: nothing met "both sessions to finish their tool round" within 15000ms`。
   我把改动 `git stash -u` 掉、在 `b947a141` 上重 build `dist` 再跑，同一条红 —— 是那一册在这台机器上本来就红着（不在判据四把尺子里）。
5. **顺手加的一格（不在施工单里，可以退）**：`Settings.forgetProject(cwd)`，由 `Workspaces.remove` 调 —— 项目删掉那一刻把那一层的缓存摘掉
   （盘上的文件不动）。不加的话那一张按目录的 `Map` 只涨不落。PM 觉得多余就摘掉那一行与那个方法。

## 六、没做完 / 留给下一笔

1. **文书改口由 PM 落**：`prd/14-settings.md`「只有一层」那一节与 `TRD.md` §18.6 末段（旧的是「一份数据根一份文件、不分用户级 / 项目级」）；
   顺带 `TRD.md` §18.3「读盘只有两处」得加一句项目那一份的读盘时机（第二节那张表可以直接抄）。
2. **`cli` 那一屏要不要显示 `layer`**：按施工单这一笔不动 —— 它今天拿到 `layer` 就丢在那儿（`preferencesOf` 只读 `key` / `value`）。
   要不要在配置中心那一屏标出「这一格来自项目那一份」，另立一条。
3. **`language` 按项目说**（第五节第 2 条）、**删实体时清项目那一份的默认项**（第五节第 3 条）：都请 PM 先裁。
4. **`references/**` 与 `dev-docs/**` 一个字没动**；`/home/ubuntu/.ai-zen` 那台真宿主没碰（用例全在 `tmpdir()` 里，`afterEach` 收干净）。
