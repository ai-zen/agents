# 第 4 笔文档：出口插件化之后 `dev-docs` 要收的那几处（只列不改）

- 2026-12-18（PM 交办：写清单，`dev-docs/**` 由 PM 改）
- 依据的提交（都在 `main`，未 push）：`19775907`（`plugins/trpc/`）→ `f7191f36`（App 持有两颗出口、`app.lock`）→ `cdf75b9e`（`token` 三趟不造 App）→ `e7b3b693`（App 是 detached 后台服务、`acp` 走 `acp.attach`）→ `c88263d8`（拉起 App 一律 `--port 0`）→ `70725ea0`（第 6 笔：ACP 直调服务、删 `link/dispatch.ts`、撤表两格）
- 本件**只列不改**：下面每一条给「现在写的是什么 → 建议改成什么」，文字可以直接抄；行号是 2026-12-18 这一天工作树上的。

---

## 一、`TRD.md` §17.1「形态」：整节换掉

现在那一节的第一段说的是「`agents-host acp` 是一个**翻译进程**……对内是那台常驻宿主的一个 ws 客户端，只调过程表里的那几格」，第二段说的是「先读 `run/host.json` 再 `kill(pid, 0)` 探活；没有或不活就自己后台拉起一台 `serve`（重定向到 `logs/acp-spawn.log`）」。这两段都已经不对：ACP 现在**在 App 里**，调的是域服务，`agents-host acp` 只剩一根管子。

建议这一节的第一、二段换成（「两条 stdio 纪律」那一段原样留着）：

> ACP 是这台 App 的**第二套控制器**：它与 tRPC/ws 那一颗出口并列，也由 App 持有（`app.acp`，`acp/AcpExit.ts`），**不经过程表** —— 那一层调的是域自己那几格服务（`acp/services.ts` 的 `AcpServices`）：`Sessions` 的 `createIn` / `resume` / `pushInto` / `historyOf` / `listViews` / `rename` / `cancel` / `close` / `delete` / `setModel` / `watch`，`Workspaces` 的 `list` / `ensure`，素材那两件事（`asset/upload.ts` 的 `uploadAsset` / `assetBytesOf`），`Forms.answer`，以及文本模型清单（`models/catalog.ts` 的 `listModels`）。tRPC 那几条过程调的是同一份方法（`session/procedures.ts` 的 handler 只剩一行调它），因此两个出口交回的是同一句话、同一个码。ACP 这一层不 import 任何一个出口的控制器文件，也不持过程表（`acp/` 里 `coreProcedures` / `coreHandlers` / `hostDispatchOf` 零命中）。
>
> **一条连接一套 `AcpAgent`**：连接里的状态（初始化前后、`sessionId` 直通 —— 我们的行 id 就是 ACP 的 sessionId、不另造映射表 —— 这一条连接上挂着哪几条订阅、问出去的表单、每个工具调用上一次发到哪一档、上一次发出去的会话元数据与配置表、这条连接自己关掉 / 删掉的那几段、重放期间扣住的片）跟着**这一条连接**走，随它收场清；共享的只有 App 上那几个域。所以两个编辑器接进同一份数据根时，是同一台 App 上的**两条** `attach`（`AcpExit.attach`），一条收场只拆它自己；`App.stop()` 的最后一步把还开着的那几条拆掉（`AcpExit.close`）。会话、消息、执行这三样都不在 ACP 这一层，在域里。
>
> **`agents-host acp` 只是启动器 + 客户端**（`packages/host/src/acp/pipe.ts` 的 `pipeAcp`）：先确保这份数据根上的 App 在跑（`host/src/app/ensure.ts` 的 `ensureApp`），再把这一根 stdio 上的 ACP 帧原样接到那台 App 已经开着的那扇门上 —— 下行走 `acp.attach`（订阅，App → 编辑器），上行走 `acp.frame`（改，编辑器 → App），两条凭同一串 `connectionId` 认作一条连接（`acp/procedures.ts`；实现在 `AcpExit.openRemote` / `deliverRemote`）。这一层不解析 ACP，也不把 ACP 的方法折成过程表上别的名字。编辑器关掉 stdin 是这一条连接正常收场；启动器被 Ctrl-C 或 `kill -9` 只带走这一根管子，App 与别的连接照旧在。
>
> **一个数据根只有一台 App**：`App` 构造时抢 `<数据根>/v2/run/app.lock`（`app/AppLock.ts` 的 `takeAppLock`：先写一份临时文件、再 `link` 到那个名字，那一步是原子的），收尾最后一格放开（`App.ts` 的 `settle()` 的 `finally`）；第二台当场拒开，句子里点名占着的那个 pid 与数据根。启动器判活读的就是这份锁（`app/ensure.ts` 的 `runningApp`：锁里那一格 pid 加 `isProcessAlive`，再等 `<数据根>/v2/run/host.json` 出现）；**陈旧锁留给下一个起来的 App 接管**，启动器不碰它。不在跑就 `spawn(process.execPath, [argv[1], "app", "--ai-zen-dir", …, …flags], { detached: true, stdio: ["ignore", sink, sink] })`（`app` 是内部子命令，`App` 本体），日志落 `<数据根>/v2/logs/app.log`（`appLogFile`），等发现文件的上界是 20 秒。

（原来第二段里「`logs/acp-spawn.log`」这个文件名已经不存在了：App 那一支的 stderr 就是 `<数据根>/v2/logs/app.log`，与 `serve` / `acp` / `send` 拉起的那一台是同一份。）

---

## 二、`TRD.md` §17.2 的一处：`systemPrompt` 的写入路径

现在那一颗 bullet 的末句是：

> 判据只在宿主一处；写入路径是 `session.create` / `session.resume` 各多一格可选 `systemPrompt`（冻结契约上的加法，`contract-freeze.json` 跟了那两行）。

建议改成（判据与行为一个字不动，只改写入路径）：

> 判据只在宿主一处（`Sessions.create` 与 `Sessions.ensureSystemPrompt`）；写入路径是 `Sessions.createIn` / `Sessions.resume` 那两个方法（`session/Sessions.ts`）。**这两格不在过程表上**：2026-12-18 撤了（`session.create` / `session.resume` 的入参里没有 `systemPrompt`，`contract-freeze.json` 那两行随之收回），因为它是 ACP 那一层要用的那一格、tRPC 那一侧没有人传它；服务层留着这项能力。

同一节里另外几处写着过程名的括号（`session/delete`（`session.delete`）、`session/set_title`（`session.title`）、「图经 `asset.upload` 落成宿主素材」）**可以不动**：那几个过程在线上还在做同一件事，只是 ACP 这一层改调服务，读的人不会认错。

---

## 三、`TRD.md` §17.4「不动的两条线」

现在第一句（「ACP 不改 tRPC 那张表：过程表已经把「名字 + 两份 schema + 实现」拆开了，适配层直接从表里取，不经过路由器」）里的**机制**已经不对（它现在一格都不从表里取）。建议：

> ACP 不改 tRPC 那张表：它调的是域自己那几格服务（§17.1），**过程表上没有一条只为 ACP 存在的入参格** —— 2026-12-18 把为它加过的两格（`session.create` / `session.resume` 的 `systemPrompt`）撤了，服务层留着能力。表上多出来那两条（`acp.attach` / `acp.frame`）不是给 ACP 这一层调的：编辑器那一头在另一个进程里时，`agents-host acp` 靠它们把那一对 stdio 架到线上（§17.1）。
>
> 也不拿 ACP 那条通道给命令行客户端下发提示——`session/prompt` 的响应会混进答案流。

（后一句原样留着。）

---

## 四、`TRD.md` §9 模块表：加 `trpc` / `acp` 两行

表里现在只有 `handoff` / `guard` / `mcp` / `upgrades` / `crash` / `auto-refresh` 六行，两颗出口没登记。建议在 `upgrades` 那一行之后（次序照「谁由产品装」—— 那两颗也是 `packages/host/src/index.ts` 的 `assemble` 里 `app.install` 的）添两行：

| 模块 | 提供 | 路由组 | 自带 |
|---|---|---|---|
| `trpc` | `app.trpc` | —（不登记过程：ws 出口放出去的就是过程表本身） | 监听口与 `host.shutdown` 那一格实现；发现文件、本机令牌、启动五行（都在 `TrpcServe.start()` 里，`App.start()` 的最后一步叫它） |
| `acp` | `app.acp` | —（`acp.attach` / `acp.frame` 在核心表上，见 §10） | 这台 App 上开着的那些 ACP 连接（`AcpExit.attach` 按条开，`close()` 收） |

两行下面建议补一句（§9 现在只说了「不装某个模块 `app.<name>` 就不存在」）：

> 这两颗也走 `app.provide`，与那六个模块同一个容器，但它们是**产品装的两颗出口**而不是可选模块：`packages/host/src/index.ts` 的 `assemble` 一律 `app.install(acpExit())` 与 `app.install(trpcServe({ host, port, relay, requestShutdown }))` —— 监听地址、端口、中转与「请这个进程退」那一格只有启动这台 App 的那一侧说得出来，所以那几格是工厂的选项。**`exit` 只选门那一档已删**：装配不因出口而变，`upgrades` 也不再按出口分岔（它只收一格 `requestExit`，`plugins/upgrades/index.ts`）。

`upgrades` 那一行本身（`提供 app.upgrades` / `路由组 host.upgrade` / `自带 版本 pin、registry 询问、退出码`）不用改。

**顺带**（可选）：§3.1 那张「`App` 上有什么」的表里没有这两格。它们不是域（是 `provide` 上来的服务），我倾向**不动** §3.1，把这件事只记在 §9。

---

## 五、`TRD.md` §10：核心表 66 → 68，并把 `systemPrompt` 那个例子换掉

现在那一句（`:422`）里三处要对：

1. 「现在核心表上是 **66** 条过程 + 一条订阅 + 六个变体」→ 名字数 **68**。顺手把订阅那个数写准：今天核心表 **68 个名字 = 43 个改 + 22 个查 + 3 条订阅**（`session.update`、`session.watch`、`acp.attach`），`contract-freeze.json` 的 `core` 是 68 条。建议写成：

   > 现在核心表上是 68 条过程（43 条改、22 条查、3 条订阅：`session.update` / `session.watch` / `acp.attach`）+ 六个变体（新增的两个变体以 `_` 开头，那是 ACP 给实现自定义留的位置）

2. 建议在这一句里补上那两个新名字的来历（只有这一处说得清）：

   > 2026-12-18 添的两条是 `acp.attach`（订阅，App → 编辑器）与 `acp.frame`（改，编辑器 → App）：编辑器那一头在另一个进程里时，`agents-host acp` 靠它们把那一对 stdio 架到这台 App 已开着的那扇门上（§17.1）。一个名字两用被否掉 —— 订阅是单向的，上行只能另占一格。

3. 「（例：`session.create` / `session.resume` 各多一格可选 `systemPrompt`，§17.2）」这个**例子要换掉**：那两格 2026-12-18 已经撤了（服务层留能力，见 §17.2），拿一个已撤的格子举例会把人往反方向带。可换的例子：`host.initialize` 出参上那一格可选 `launcher`（同一节里 `launcher` 的数字见 9.12）。

---

## 六、`TRD.md` §12：子命令那一句（PM 的清单里没点，但它已经对不上）

现在（`:455`）：

> 只做产品决定：数据根、端口、插件清单、默认值、**五个子命令（`serve` / `send` / `token` / `version` / `--help`）**、信号。

今天是七个名字，且 `serve` 的语义变了。建议：

> 只做产品决定：数据根、端口、插件清单、默认值、**七个子命令（`serve` / `stop` / `acp` / `send` / `token` / `version` / `--help`，外加一个内部子命令 `app`）**、信号。

再补一句（放在这一节里，与「装配根之后把其余交给 SDK」并着）：

> `agents-host <cmd>` 是**启动器 + 客户端**：`serve` / `acp` / `send` / `stop` 都先确保这份数据根上的 App 在跑（`stop` 例外：不在跑就说一句退 0，不为了停而先起一台），App 本体是内部子命令 `app`（`packages/host/src/cli.ts` 的 `runApp`）—— 它自己开 ws 那个口子、写发现文件、交令牌、打启动五行，一直服务到一次中断信号或有人叫它关（`host.shutdown`）。`serve` **不再前台常驻**。

---

## 七、`ACCEPTANCE.md` 九、宿主运维：六条坐标重指

六条的行为一个字不变，改的只是「新落点」那一格里的坐标与一句话。逐条给「现在写着什么 → 换成什么」。

### 9.3（启动五行）

现在末格：「`packages/host/src/cli.ts` 的启动五行；凭证那一行由 `const local = options.host === LOOPBACK` 分岔：本机实例报真实路径（`paths.tokenFile`，即 `<数据根>/v2/run/token`，由 `credential/local.ts` 的 `ensureLocalToken` 真的写出来），对外实例报 `Run "agents-host token create --note <note>" to mint a credential, …`」

换成：

> `packages/sdk/src/plugins/trpc/TrpcServe.ts` 的 `start()`（`:90`）：第一行 `listening on ws://…` 由 `packages/sdk/src/server/trpc.ts:367` 打（`writeHostFile` 排在它前面，`:353`），下面四行在 `TrpcServe.ts:123-130`（`version:` / `discovery file:` / `logs:` / 凭证那一行）；分岔那一格是 `const local = options.host === LOOPBACK_ADDRESS`（`:97`）—— 本机实例报真实路径（`paths.tokenFile`，即 `<数据根>/v2/run/token`，由 `credential/local.ts:19` 的 `ensureLocalToken` 在绑端口之前写出来），对外实例报 `Run "agents-host token create --note <note>" to mint a credential, then hand it to the device that connects`。**这五行落在 App 自己那份日志里**（`<数据根>/v2/logs/app.log`）：`agents-host serve` 不再前台常驻，`packages/host/src/cli.ts:636` 只确保 App 在跑，报的是 `serving at <url> (pid N, data root <路径>)` 与 `logs: <app.log>` 两行。

### 9.4（第二台不抢端口）

现在末格：「`packages/host/src/hostFile.ts`（`isProcessAlive`：只有 `ESRCH` 算死）+ `packages/host/src/cli.ts`（起来先读发现文件，活着就打印它的地址并以 0 退出，不抢端口也不改文件）。实测：同一数据根起第二台，stderr 一行 `already serving at ws://… (pid …, data root: …): nothing to do`，退出码 0」

换成：

> 单实例的判据是那一把锁：`packages/sdk/src/app/AppLock.ts:40` 的 `takeAppLock`（`App` 构造时抢，`packages/sdk/src/app/App.ts:425`；收尾最后一格放开，`App.ts:567`）—— 第二台 App 当场拒开，句子点名占着的 pid 与数据根。启动器那一侧读同一份锁判活：`packages/host/src/app/ensure.ts:53` 的 `runningApp`（锁里那一格 pid + `isProcessAlive`，再等 `host.json` 出现），`ensureApp` 在 `:70`。`packages/host/src/cli.ts:636` 的 `serve`：本就在跑就报一句 `already serving at ws://… (pid …, data root: …): nothing to do` 并以 0 退出，不抢端口也不改那份文件；不在跑就拉起一台（`:686` 的 `runAcpExit` 与 `:463` 的 `runSend` 走同一个 `ensureApp`，`:702` 的 `runStop` 只问 `runningApp`、不在跑就说一句退 0、**不为了停而先起一台**）。`isProcessAlive` 在 `packages/sdk/src/server/HostFile.ts:76`（只有 `ESRCH` 算死）。

### 9.7（对外实例不落本机凭证文件）

现在末格：「`packages/host/src/cli.ts` 的 `serve()`：本机实例在 `listen` 之前调 `ensureLocalToken(new Credentials(app), paths.tokenFile)`，对外实例一步都不碰（`run/` 下只写发现文件）；`packages/sdk/src/credential/local.ts` 的 `ensureLocalToken`。……」

换成只改前半句（后面那两段「判据 `acp-smoke` 11.2 那一带……」「**对外那台机器上的凭证就是设备连上来时交的那一串**……」原样留着）：

> `packages/sdk/src/plugins/trpc/TrpcServe.ts` 的 `start()`：只有本机那一档（`const local = options.host === LOOPBACK_ADDRESS`，`:97`）调 `ensureLocalToken(new Credentials(app), paths.tokenFile)`（`:99`，排在绑端口之前：写不进去就当场失败，不会先占住端口），对外实例一步都不碰（`v2/run/` 下只写发现文件）；`packages/sdk/src/credential/local.ts:19` 的 `ensureLocalToken`。

### 9.12（只认一个具体版本号）

这一格里有三处坐标要换（行为与那几段判词一个字不动）：

- 「`host.upgrade`（只收一个具体号，`packages/sdk/src/host/lifecycle.ts:41` 的 `VERSION`）」→ 「`host.upgrade`（只收一个具体号，版本号形状那一格是 `packages/sdk/src/plugins/upgrades/Upgrades.ts:46` 的 `VERSION`；`packages/sdk/src/host/lifecycle.ts` 已删）」。
- 「线上的那一格是 `plugins/upgrades/procedures.ts` 的 `host.upgrade`（表 `:28`、实现 `:43`），装配在 `plugins/upgrades/index.ts:50`」→ 「线上的那一格是 `plugins/upgrades/procedures.ts` 的 `host.upgrade`（表 `:28`、实现 `:43`），装配在 `plugins/upgrades/index.ts:45` 的 `upgrades()`（`app.provide("upgrades", …)` 在 `:57`）」——那两个行号还准，只是 `:50` 今天落在 `install` 那一行上方两三行里，顺手对齐。
- 「`Upgrades.ts:122` 的 `upgrade(version)`」→ `packages/sdk/src/plugins/upgrades/Upgrades.ts:124` 的 `upgrade(version)`。

### 9.14（退出码 75）

现在末格开着：「`packages/sdk/src/plugins/upgrades/Upgrades.ts:30`（`UPGRADE_EXIT_CODE = 75`）；模块只调 `requestExit(code)`，退出仍归宿主：`packages/sdk/src/host/lifecycle.ts:78` 的 `requestUpgradeExit` 排一个 `setImmediate`（`:97`）先收尾再按那个码退，正常关闭走 `0`，退出码只交一次。」

换成（后面那一段 2026-12-15 的远端记述原样留着）：

> `packages/sdk/src/plugins/upgrades/Upgrades.ts:30`（`UPGRADE_EXIT_CODE = 75`）；模块只调 `requestExit(code)`（`:155`），退出仍归宿主：`packages/host/src/cli.ts:556` 的 `lifetimeOf()` 交出那一格能力（`:589` 的 `requestExit` → `exitAfterStop(code, code, "Upgrade shutdown")`：`setImmediate` 排到答复写回之后再 `stop()`（`App.stop()` + 关库）再按那个码退），正常关闭走同一处、退 `0`（`requestShutdown` → `exitAfterStop(0, 1, "Shutdown")`）；`host/lifecycle.ts` 已删。

### 9.19（收尾与退出是同一套）

现在末格：「`packages/host/src/cli.ts:160-165`（`SIGINT` / `SIGTERM` 走同一个 `finish`）+ `HostLifecycle.stop()` 的 `stopping` 那一格（第二次信号拿到的是同一句 promise，不触发第二遍收尾）」

换成：

> 信号只打在 App 那一支（`agents-host app`，`packages/host/src/cli.ts:600` 的 `runApp`）：`cli.ts:478` 的 `waitForSignal()` 让 `SIGINT` / `SIGTERM` 走同一个 `finish`（先摘掉两个听众再 resolve，所以第二个信号没有听众、按默认处置走，不会再触发一遍收尾），收尾在 `runApp` 的 `finally`（`lifetime.stop()`：`App.stop()` 再 `closeStore()`）。`App.stop()` 是单飞（`packages/sdk/src/app/App.ts:546`，`stopping` 那一格记着那一句 promise），收尾次序是 `sessions.closeAll()` → `modules.close()`（`App.ts:560` 的 `settle`），最后 `finally` 里放开 `app.lock`（`:567`）。ws 那个口子的收在 `plugins/trpc/TrpcServe.ts:146` 的 `close()`（停中转 → 关监听 → 清发现文件）。启动器那几条命令（`serve` / `acp` / `send` / `stop`）不跑这一套：它们不造 App。

---

## 八、我核过的、**不用动**的

- §17.2 的「做 / 不做」两张清单（方法、能力广告、`replayFrom`、表单、`mcpServers` 明拒、`session/prompt` 的三种块）：行为没变。
- §17.3「用官方 SDK，不手写协议」：那一节只提 SDK 与三个版本号，与出口怎么装无关。今天三个版本号由 `app.versions` 直接给（`acp/agent.ts` 的 `initialize`），`host.initialize` 那条过程仍在、报的是同一份。
- §17.1 的「两条 stdio 纪律」（stdout 只有 ACP 帧、日志走 stderr；纯 stdio 客户端不许继承宿主 stdout）：`packages/host/src/acp/pipe.ts` 的文件头就引它，原样有效。
- §10 里「**投递是 keyed 的**」那一段（`session.push` 收可选 `idempotencyKey`、交回 `messageId`）：形状没变，只是 ACP 那一层改调 `Sessions.pushInto`。
- §10 末两段（设置那一域两条、模型那一域那一组）：这一次没碰。
- 9.9 那一格里的「ACP 走这一条，令牌不进 stdout」：仍然准（`pipeAcp` 从 `<数据根>/v2/run/token` 读，`credential/local.ts:39` 的 `localToken`）。
- 9.6 / 9.5（明文 ws、`--public`）：`listen` 那一条路没动。

---

## 九、两处「我可能看漏、请你顺手看一眼」

1. §17.1 原来那句「`sessionId` 直通（我们的行 id 就是 ACP 的 sessionId，不另造映射表）」我留在新文字里了（还是事实）；「不持业务状态」那句我删了 —— 现在的说法（会话、消息、执行三样都在域里）比它准，但那半句「**不持业务状态**」你若要留，可与上面第二段并着留。
2. `ACCEPTANCE.md` 里还有别处引用了已删的 `packages/sdk/src/host/lifecycle.ts`（第 9.11 行那一格末句写着 `packages/sdk/src/host/lifecycle.ts:41` 的 `VERSION`）。这一条不在你点的六条里，我列在这里：同样换成 `plugins/upgrades/Upgrades.ts:46` 即可。

---

## 附：核对用的命令（我自己跑过的）

```
node scripts/contract-freeze.mjs                 # ok 五张表逐条相同（core 68 / guard 1 / handoff 4 / mcp 3 / upgrades 1）
grep -rn "coreProcedures\|coreHandlers\|hostDispatchOf\|AcpHost" packages/sdk/src/acp   # 零命中
grep -rn "output\.parse" packages/sdk/src/acp                                          # 零命中
ls packages/sdk/src/host/                                                              # 没有 lifecycle.ts
ls packages/sdk/src/link/                                                              # 没有 dispatch.ts
grep -n "app.install(" packages/host/src/index.ts                                      # acpExit() 与 trpcServe({…}) 各一行
cd packages/sdk && npx vitest run                                                      # 69 文件 / 488 条全绿
```
