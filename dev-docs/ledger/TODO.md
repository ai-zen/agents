# 还没做的事

> 这一册只放「下一轮要做的事」。上一轮（v3）的迁移项、改名波及、未落地坐标全部作废，原样留在 `GRAVE.md` 附录里备查。
>
> 开工前先读 [`LESSONS.md`](LESSONS.md)。v4 的起点是空的：`packages/*/src` 已清空，`pnpm -r build` 现在是红的，这是预期——先立骨架，再做一条纵切跑通，之后才搬行为（见 [`TRD.md`](../TRD.md) §14）。

每条写清三样：现在是什么行为、要变成什么行为、怎么算做完了。写不全就说明还没想清，别写进来。做掉之后从这里删掉。

需求见 [`PRD.md`](../PRD.md)，技术口径见 [`TRD.md`](../TRD.md)。

---

## 一、人类拍板的产品待办


与实现轮次无关，换几轮重构都仍然有效。编号沿用原号，空号是已经做掉或并走的。

### 9.（专项 · **2026-12-18 本轮收口**）尽可能减少代码量

删掉没人调用的实现、没有信息量的包装层、复写两遍的同一段逻辑，以及与「不会发生的处境」配套的防御代码。要抓的不是行数，是「用一大段复杂代码实现一件本来很简单的事」。

不许为了删除而删用例或真需要的分支，也不许为统一两处相似而新加一层抽象。

**怎么算做完**：每处删除都说得清删了什么、为什么它不会再用到；结构上能指到「这件事现在只有一处实现」。上一轮（v3）清过的那一批清单在 `GRAVE.md` 附录里，不作数——它针对的是旧树。

**2026-12-18 在做**（仓主点了三类问题）：① host 专用代码写在 sdk；② sdk 的注释（判准两条：只写必要的 / 写成能读懂的中文，已写进 `AGENTS.md`）；③ 过度封装与一次性工具函数。施工单与进度在 `.ai-zen/pm-reports/code-reduction-plan.md`；另有一单在把 **ACP 与 tRPC 收成 App 的两颗出口插件**（`acp-exit-plan.md`，仓主原则：「App 拥有服务器」）。

**2026-12-18 加做一条（仓主裁）**：**摘掉 subagent-as-tool**（`plugins/subagents` / `AgentToolLazy` /
`call_skill_sub_agent` / 权限的 `subagents` 维 / `_subagent` 变体 / cli 里显示子代理那一块）—— 子会话那一套
（`peer-sessions` ＋ `lineage`）已在，委派只留一条路。施工单 `.ai-zen/pm-reports/subagent-as-tool-removal.md`。

**本轮做完的（2026-12-18，逐笔清单在 `.ai-zen/pm-reports/`）**：批 A 注释（37 文件 / 47 笔，注释 8105 → 7240，
−865 行；判准两条已写进 `AGENTS.md`）｜批 B 过度封装与一次性工具函数（22 笔，生产码净 −101 行）｜批 C
`send/` 与 `relay/` 搬进 `packages/host`（两个子路径退场）｜ACP 与 tRPC 收成 App 的两颗出口插件、ACP 直调域服务
（删 `link/dispatch.ts`）｜摘掉 subagent-as-tool（委派只剩子会话）｜`usage_update` / `subagent_update` 接上｜
扫盘审查插件（`scan-guard`）。**剩下没做的小尾巴**：`acp/agent.ts` 两处「没把握没删」的注释（判了不动）；
用户旧盘上的 `sub-agents/*.json` 与 `function` / `subagents` 格不迁移（由未知格点名）。

### 19.（专项 · **长期待办**）尽可能减少测试时间

**这一条没有「做完」**（仓主 2026-12-18：压缩测试时间是长期待办）—— 它一直挂在册上，不按「结掉」处理。

**现在**（2026-12-18 量，本机）：`agents` 仓 —— `sdk` 68 文件 / 496 条 ≈ **37 s**（vitest 自报「测试占 92%」），`core` 1 文件 / 1 条 < 1 s，`host` 与 `relay` 没有用例（`--passWithNoTests`）；`cli` 仓 —— 76 文件 / 1393 条 ≈ **106 s**（测试占 93%）。根的 `pnpm test` 除了跑用例，还要先 build relay / sdk / host 三包。**大头就是 cli 那 106 s 与 sdk 那 37 s。**

**朝哪儿走**：覆盖面不变（一条用例不许删、断言不许改弱；慢而该跑的照跑），墙钟更短；每次动测试（新增、改动、上一轮优化落地）都顺手照这一条看一遍。

**2026-12-18 第一批（sdk 已落）**：36.03 s → **21.2 s（−41%）** —— `bed.until` 20→5 ms（`7e803296`）、`acp/forward`·`forms` 收尾改成等 `serve()` 解开（`f82d2f63`）、`vitest.config.ts` 的 `maxWorkers: 2`（`c187b93c`，十遍 20.90–21.55 s）、`AcpAgent.serve()` 收场等自己起的账落定（`b1ecf82d`，+1 条钉住用例 → 69 文件 / 489 条）。**欠着**：cli 三处 `untilNoHosts` 收尾循环（估 −4.80 s）与 cli 的 `maxWorkers`（等那两条插件用例的节拍修好）—— 卡在 cli 仓那 5 个未提交文件上。普查与实测数在 `.ai-zen/pm-reports/test-time-survey.md` 与 `test-time-impl.md`。

**怎么动手**：先量出慢在哪（哪几个文件 / 哪几条用例吃了大头：真慢、空转等待、还是每条之间重复装配），出清单再改。改法只许动「怎么跑」的浪费：串行改并行、共享只读夹具、替掉固定的等待、把重复装配收成一处 —— 不许把慢用例删掉或改成不测。



### 20. 文档收敛以及编写 README

**现在**：`agents` 仓**没有根 README**（只有 `packages/core`、`packages/host` 各自一份）；
`dev-docs/` 整份 4535 行 —— `TRD.md` 929、`PRD.md` 45 ＋ `prd/` 17 篇、`ledger/` 8 册 2057 行
（ACCEPTANCE 663、CONFORMANCE 531、LESSONS 299、DEFENSIVE 161、CONTRACT-GAPS 136、CLI-PORTING 130、
PROBLEMS 69、TODO 68）；另有一堆只活在 `.ai-zen/pm-reports/` 里的施工单与回报（未进仓）。`cli` 仓另有一套：
`README.md` / `README.zh.md`、`docs/{zh,en}`、`dev-docs/ledger/`。**今天一整轮（两颗出口插件、ACP 直调服务、
摘掉 subagent-as-tool、`scan-guard`、`usage_update` / `subagent_update`）之后，文档又漂了一批** ——
有的坐标指着已删的文件，有的是成段的历史记账（「旧版……」「2026-12-xx 收口……」）已经读不出当下的口径。

**要变成什么**：**先有一份能让人上手的 README**；再把 `dev-docs/` 收成读得动的一份：**当下的口径**与
**历史记账**分开，过期的、作废的从主线里挪走（`GRAVE.md` / `LESSONS.md` 那一栈是历史，不是现行）。

**怎么算做完**（待仓主定，这是候选）：

- `agents/README.md`（要不要 `README.zh.md` 一起，仓主定）：这是什么、怎么装、怎么跑（`agents-host` 的
  子命令、`acp` 怎么接编辑器）、配置在哪儿（`settings.json` / `settings` 域 / `models.*`）、测试怎么跑
  （包序与时长）、设计文档从哪儿进；
- `dev-docs/` 的**入口地图**：一份说清哪份讲什么、哪些是现行口径、哪些只是历史；`TRD.md` / `ACCEPTANCE.md`
  / `CONFORMANCE.md` 里**不再有指向已删代码的坐标**；
- `cli` 的 `README` 与 `docs/` 同一次对齐（它那两份今天也没跟）。

**开工前先给清单**（改哪些、删哪些、哪些留作历史）—— 文档是 PM 收口的，但这一项是**人类拍板的产品待办**
（范围、写到多细、README 给谁看，都等仓主定）。


---

### 21.（结构 · 2026-12-19 仓主记）`sdk/src` 的子目录与 `app.<域>` 对域对称

- **现在**：`packages/sdk/src/` 是一排顶层目录（`acp` `app` `asset` `config` `credential` `definition`
  `factory` `form` `host` `link` `models` `notice` `plugin` `plugins` `search` `server` `server-client`
  `session` `settings` `store` `workspace`）＋ 顶层的 `index.ts` / `version.test.ts`。有些与根上那些
  `app.<域>` 一一对得上（`settings` / `session` / `workspace` / `notice` / `asset` / `credential` /
  `search` / `definition` / `form`）；有些是跨域的壳或基础设施（`server` / `server-client` / `store` /
  `factory` / `plugin` / `plugins` / `link` / `host` / `config` / `app` / `acp`）—— 一个域的规矩、类型、
  行 / 活物 / 它的过程 handler 与用例，今天有几段落在顶层这些文件夹里，得打开文件才知道它说的是哪个域。
- **要变成**：**专属某一个域的代码收敛到那个域的文件夹下**，不要都堆在顶层文件夹里；不是域的东西（真正
  跨域的装配、`store`）留顶层、照旧 —— **出口与它的默认实现（`server/` / `server-client/` 这种）按约定
  就住在顶层文件夹**，不往某个域里塞。
  **放哪儿有两种搬法，还没定哪一种**（仓主 2026-12-19：前一句「`src` 下文件夹跟 `app.xxx` 对域对称」
  只是其中一种，不一定对）：
  - **A. `src/<域>/`**（今天的形状）：顶层一域一目录，靠「一个目录就是一个域」看；
  - **B. `src/modules/<域>/` 或 `src/domains/<域>/`**：域代码统一收进一个容器目录，顶层只剩非域的东西
    （`app` / `server` / `server-client` / `store` / `factory` …），一眼看得出哪些是域、哪些不是。
  两种都不是定论：先攒「哪种更合理」的判据（顶层一眼读得出域 / 非域；引用路径别长得离谱；与
  `TRD.md` §14 那句「`sdk/src/<域>/` 一域一目录，没有 `infra/`、没有 `modules/`」的口径一致或该改）——
  **动结构前先让仓主拍板选哪种**。
  **别一刀切**：按「这段代码说的是谁的规则 / 谁在用」判，不按名字搬；两个域共用的通用货（id、文本宽度、
  时间这类）留在共享处，别为了对称硬塞进某个域；名字也不必字字对齐。
  一次不做整仓大搬：谁动到哪一块，顺手把那一块收敛对；要搬就得把 `sdk` / `host` / `relay` / `cli` 的
  引用与 `exports` 同笔跟上。
- **算做完**：这类结构理顺没有「一次做完」。下一轮站得住的判据：逐个顶层目录能说清它属于哪个
  `app.<域>`、为什么留顶层；出现「只有域 A 用、却写在域 B 或顶层」的代码就搬过去；搬完 `sdk` 全套绿、
  `check:contract` 五表照旧、`cli` 编得过。

## 二、客户端仓（`cli`）的开口项

- **`cli` 设置那一屏显示 `layer` —— 2026-12-18 收口**（`cli` `55596aa`）：`src/tui/screens/settings.tsx` 的 `SettingRow` 换成 `SettingRowWithLayer`，只在 `layer === "workspace"`（项目那一份把它压住了）那一行印一句「来自项目那一份（改这里不会覆盖它）」；`user` 与 `default` 不印（那是常态）。词条 zh / en 各一条，`dict-guard` 绿；`cli` 76 文件 1393 条全绿。PM 裁的两条：只标 `workspace`；标记是一段成品句、不加第五列。回报在 `.ai-zen/pm-reports/settings-layer-impl.md`。（原条目：「`settings.get` 每行带 `layer`，设置那一屏还是照旧那三列」—— 2026-12-17 记。）

- **`plugins.*` 的界面 —— 2026-12-16 收口**（`cli` `c3e1a5a`）：宿主侧两条过程 `plugins.list` / `plugins.setEnabled` 上了之后，客户端接上并画了一屏 —— 入口是**配置中心菜单里的「插件」项**（`src/tui/config-wizard/step-plugins.tsx` ＋ `src/tui/screens/plugins.tsx`），理由是插件启停是宿主全局状态、与设置同档，复用配置中心那套界面与「回执整份替换」的手法，不新造第二套界面；类型从 `HostHandles["api"]` 派生（`src/plugins.ts`），不手写第二份过程名。屏上：出厂行只读、用户行带开关；`enabled`（愿望）与 `state`（这次启动的实际结果）两格分开显示，不一致时按两个方向提示「重启宿主后生效」，不另造第三格；`reason` 与顶层 `stateError` 原样上屏（宿主渲染好的成品句，不重译）；`setEnabled` 三种错照 `settings.set` 的既有手法把宿主原话显示。词条 14 条（`zh-wizard` / `en-wizard` 各一份，`dict-guard` 过）；用例 13 条（`plugins.test.tsx` 9 ＋ `config-wizard.test.tsx` 4），`cli` 总用例 1366 → 1379。**PM 裁的两条**：三种错不另养分类文案（出厂行没有开关，`plugin-not-toggleable` 在界面上不可达；其余照原话上屏）；`stateError` 时不锁开关（点下去宿主拒写并给出同一份文件的同一句错，比一个点不动的开关多说一句）。

- **`dict-guard.test.ts` 暂缓搬运**：旧仓那道守卫扫全仓找「每条词条有没有人取」，而今天 679 条里只有一小半有消费者（`/` 命令面与 TUI 刚刚落地），搬进来早就是必红的假红。判词：**等工包 E 落地后原样搬**；不许为了让它绿而删词条。那一轮按裁定把没有生产者的词条删了 34 条：`connect.*` 18 / `ws.*` 9 / `download.*` 4 随那三屏一并删（回来时从 `reference/cli/src/i18n/` 原样搬），`notice.startFailed` / `notice.formsReadFailed` / `notice.noticesCatchupFailed` 三条删 —— 新版会话层把失败抛给调用方、不再发通知，那是有意的形状，不是漏搬；`notice.mentionNoWorkspace` 留着，产生处由 E 补。守卫同日收紧：扫生产码时排掉 `*.test.ts(x)`，于是「只被用例当夹具引用」的词条也会报出来。**2026-12-15**：`connect.*` / `ws.*` / `download.*` 那三组随三块屏回来了（`connect.tsx` / `workspace-pick.tsx` / `host-download.tsx` —— 那两条「不给落点」「删」的判词 2026-12-15 一并作废），另加「记住密码」那一问的 6 条与 `download.stage.downloading` 1 条；守卫现在仍然绿。
- **`cmd.agent.unavailable` 删**：它只出现在同文件里 `t("cmd.agent.unavailableReason", …)` 的开头。判词：**被 `cmd.agent.unavailableReason` 取代了**（后者今天有人取）—— 旧的短句被新的长句替掉，不是亏空。
- **守卫的孤儿检查改判边界**（同日）：一条键「被取」的依据是它在生产码里作为**一个完整的键**出现（前后不能还是键名字符），`t("cmd.ws.title")` 里那段 `ws.title` 不再算 `ws.title` 有人取；键名字符按 Unicode 字母算（键即原文，`这条路上看不到这一段了` 整条就是一条键）。上面这两条就是改判后报出来的，改完只剩它们两条。
- **客户端本机的 `warn` 不造通知栏那一层**（同日裁定）：进界面之后一句本机告警直接写 stderr，会在全屏上划过一帧。判词：**不造** —— 把本机 `warn` 转成通知的旧做法建在 `@ai-zen/agents-logger`（`LogSink` / `LogRecord`）与 `log-notices` 上，那两份都判「不搬」，而行为账里也没有对应行；为一句告警再造一层通知是反向的。现在这句照旧写 stderr；哪天真出现「本机告警必须留痕」的用例，再从通知域那头接。
- **`AppConfig` 那一份人可编辑文件的键还没人认领** —— **2026-12-16：认领那半收口了，同一天又换了形状**（`agents` `9b43745f`）：`config.json` 的顶层键现在有认领机制（`app/Rows.ts` 的 `RowEntity` 多一种 `"config"`；第一颗认领方 `plugins/auto-refresh/cells.ts`，那一格是刷新的时机；`Config.patch()` 落盘前逐格问 `checkFile`；读的时候点名未知顶层键；`grep -rn autoRefreshTools packages/sdk/src/config/` 零命中）。**同一天仓主裁了新形状**（`TRD.md` §18「设置」、`prd/14-settings.md`）：`config.json` 改 `settings.json`、一份内置设置对象 + 一张登记表（键 / 类型 / 默认 / 取值集合 / 一句人话）+ 一条通用写口（`settings.get` / `settings.set`），模型 / 端点 / 图片模型搬出配置域进 `Store`。认领那三格（键 / 谁认的 / 写盘前那一判）就是那条登记的雏形；按 §18 实施之后 `Rows` 那张表回到它本来的两种（会话行、定义行）。**下一步不是「再补认领」，是按 §18 分期实施。**
- **客户端那一侧要开一格钟** —— **2026-12-16 收口**（`agents` `35121cd5` / `cli` `5155983`）：那一格钟整条客户端路都收得住 —— `connectHost`（`HostClientOptions.now`，缺省 `Date.now` 是**默认实现**不是兜底）→ `linkHost`（`HostLinkOptions.now`，原样交给两处 `dialOnce`）→ `cli` 的连接口（`OpenHostOptions.now`，两处 `connectHostApi`）。用例台面各发一格：`sdk/test/bed.ts` 的 `bedClock` 与 `cli/src/test-support/clock.ts` 的 `benchClock`（`now` 与 `wait` 绑成一个对象 —— 塞一格不动的钟这种接法在类型上不存在；十五个用例文件里各写一遍的 `until` 收成一处）。缝里剩的：`cli/src/host-status.ts` 的探活不带钟（没有消费者会传，按「不为对称加一格」没做）。
- **设置域三期已收（2026-12-16）**：`TRD.md` §18 与 `prd/14-settings.md` 那一刀分三期落完 —— **第一期**（`agents` `cd4f8a7e` … `d679d93d`、`cli` `ba12048` / `fe5f3fa`）：`app.settings` 域、内置设置对象、登记表、`settings.json`（JSONC、只改一格、未知键点名一次）、坏文件按默认跑并点名，`cli` 那套手写逐格界面与 32 条词条一起删；**第二期**（`agents` `19ccaa75` … `682327e1`、`cli` `051fbca`）：模型 / 端点 / 图片模型进 `Store` 三组、出厂清单留在 `sdk/src/factory/`、列表读口把两份合成一份、`models.*` 十四只、`SettingRow.choices`、12 条 `config.*` 与 `config.get` 退场（核心表 64 条）；**第三期**（`agents` `ef0bb996` … `c3efe995`、`cli` `e9be6b3`）：`config/normalize.ts` 整份删、`bootstrap.ts` 不再播种 / 恢复 / 同步 `config.json`、`Config` 不再读它（`document` / `read()` / `reportUnknownFields()` / `CORE_CONFIG_FIELDS` / `refuseForeign` 退场），空数据根起宿主之后盘上没有 `config.json`。**老数据根 `config.json` 的迁移判为不做**（`prd/01-decisions.md` 1.9 那一行用户决策：迁移或识别旧数据不做；仓主 2026-12-16 选 A）—— 那份文件不读、不迁、不动，代价是里面用户自建的端点 / 模型此后产品看不见。**那两笔尾巴 2026-12-17 都收了**：未知格那一半（`agents` `672ea6cb` 把 `models` / `imageModels` 条目内与 `agents/<id>.json` 的未知格点名、`c7d89a56` 接上 `sub-agents/*.json`，用例 `src/settings/unknown-cells.test.ts`）、`paths.configFile`（`agents` `8010c37b` / `cli` `9d985f7`，下一条）。施工单与裁定记录在 `.ai-zen/pm-reports/phase-plan.md`。
- **`paths.configFile` —— 2026-12-17 收口**：那一格删了（`agents` `8010c37b` 删 `Paths.configFile` 那一格，`cli` `9d985f7` 把四份用例台面改成用 `pathsFor(dataRoot).generationDir` 那个显式目录口）；`grep -rn configFile` 在 `agents` 的 `packages/sdk/src` / `packages/host/src` 与 `cli/src` 三处零命中。顺带：`config.json` 还剩 33 处命中已归好类（出厂 `seed.config` 仍在用 9 处、历史来历 15 处、用例台面 5 处、说法跟不上代码 4 处）。

