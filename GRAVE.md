# 坟场：第二次重构（v3）终止

写于 2026-12-10。用户宣告第二次重构失败，全部工作收进坟墓分支。

原因不写在这里的判词里：**结构没做错，是没有走到"能用"**。下面只记事实，够后来的人判断值不值得从里面捡东西。

## 坟场在哪

| 仓 | 坟墓分支 | 说明 |
|---|---|---|
| `agents` | `grave/v3` @ `08d74154` | 731 个提交。26 条支线的历史全部收进来（`-s ours` 合并，**内容冲突不处理**，树保持主线那一棵） |
| `cli` | `grave/v3` @ `d912ab5` | cli 仓的接线半成品，同样只收历史 |

两个仓各有标签指着两轮重构的尖端：

| 标签 | 是什么 |
|---|---|
| `grave/v2-first-rewrite` | **第一轮重构（v2）**：`agents` 在 `efd05653`（三层重写 `8548684b` + 两笔文档），`cli` 在 `1829874`（客户端换到新连接面） |
| `grave/v3-second-rewrite` | 第二轮重构（v3），也就是本文件记录的这一轮 |

第一轮（v2）同样被判定不可用。它把旧版 33k 行整块搬到 core / sdk / host 三层上，同时改形状，于是每一处只能靠「看起来对」判断；`TOOLS.md` 记的那批「逐条抄了工具的 `call`、漏掉 `isAvailable` 与参数表」就是那一轮的标本。它的**唯一遗产是文档**：`TRD.md`、`NAMES.md`、`PRD-GAPS.md`、`PRD.md` 与 `prd/*`、`ACCEPTANCE.md` 这套口径都是那一轮写出来的，v3 与 v4 都在用。要取它的代码：`git show grave/v2-first-rewrite:path`。

**支线分支已删**（内容全部可从 `grave/v3` 抵达，下面的提交哈希就是入口）。取某一条的某个文件用 `git show <哈希>:path`，要看它的完整改动用 `git log <哈希>`。

| 支线 | 尖端 | 最后一步做到哪 |
|---|---|---|
| `work/w11-host-thin` | `b99a53f6` | host 收口做完（host/src 3308 → 扣掉已进主线的模块旧副本后 2139） |
| `work/w15-assembly` | `7c0e63d4` | 装配根（`Source` 三趟 + 三道筛 + `host.diagnostics`），rebase 中途丢了解冲突那部分 |
| `work/w2-tools` | `5ff66ce9` | 22 把工具无状态单例、删 `ToolEnv`；也丢了解冲突那部分 |
| `work/w14-wire2` | `f0095517` | 域错误 `reason` 封闭联合 + `ClientError.reason` |
| `work/w14-wire` | `e398cfa2` | 契约表驱动、`LocalHostApi` 62 方法、`changeInput` 泛型 |
| `work/w5-server-client` | `3b4759d6` | 客户端扁平面（37 条映射） |
| `work/w7-handoff` | `c5d08571` | 交接收成模块包 |
| `work/w6-mcp` | `6e96e558` | MCP 收成模块包 |
| `work/w8-ops` | `ef9ddc37` | 升级与崩溃两个模块 + 事件名对齐 `TRD §6.4` |
| `work/w1-spine` | `81f7b0ac` | 单根 `App`、行与活物两张表、`Store` 八组、host 用例面归零 |
| `work/w5-assets` | `0722f103` | 素材关联表 + 内存缓存 + 方言同步取 |
| `work/w5-store-contract` | `1d1f1e3b` | `Store` 契约履约用例 66 条 |
| `work/w5-config-recovery` | `be051955` | 配置恢复出厂挂到全局通知 |
| `work/w5-broken-definitions` | `5a500d27` | 坏定义跳过 + 警告，不拦启动 |
| `work/w5-delivery` | `c58dba14` | 造模型时把素材那一格递给方言 |
| `work/w5-sweep` | `d9d91e77` | 清除死代码（`--noUnusedLocals` 归零） |
| `work/w5-logger-into-sdk` | `ba133b6c` | `agents-logger` 并入 sdk（未完成） |
| `work/w3-core` / `work/w9-guard` | `62620ba3` | core 处处：`use(hooks)`、`pending`、`push`/`send`/`runOnce` |
| `work/w11-guard` | `dd35e5a4` | 四个注册口 + `guard` 模块 + `ext` 认领 |
| `work/w13-e2e` | `d553aab9` | 能力按目录分层发现、刷新后重装活着的会话 |
| `work/w12-docs` | `a211a959` | 五份 README 跟 v3 对齐 |
| `work/w10-prd` | `fb79cea2` | PRD 补记 31 条 + `ACCEPTANCE.md` 238 行 |
| `work/w16-plugin` / `work/w6-restore` | `fcd9c3f3` | 主线尖端快照（这两条没有自己的改动） |

## 起点与终点

- 起点：`main` @ `abd92164`（旧版发版点，跑在用户机器上的 `0.2.0-alpha.12`）。
- 终点：`feat/v3` @ `f94e0d21`（坟墓分支的父提交）。
- 行数变化（主线 `feat/v3`）：`host/src` 10952 → **5017**（−54%）；`sdk/src` 从约 16k → **25139**；`core/src` 3628。
- 若把 `work/w11-host-thin` 合进来：`host/src` **3308**（扣掉已进主线的模块旧副本 1169 行之后 **2139**），`sdk/src` 24970。

## 做成了什么（可以直接捡的）

| 东西 | 位置 | 状态 |
|---|---|---|
| 单根上下文 `App` + `AppDeps` 七格 + `XxxDeps = Pick<App,…>` | `sdk/src/app/App.ts` | 完好，`App.start()` / `App.stop()` 收拢了起停 |
| 行与活物两张表 | `sdk/src/{workspace,session}/` | `rows` + `live`，`Session` 持 `agent`；`AgentRuntime` / `Scopes` 两个类消失 |
| `Store` 八组 + `Blobs` | `sdk/src/store/` | 同步契约，`SqliteStore` 唯一实现，`:memory:` 供用例 |
| 九个域 | `sdk/src/{workspace,session,notice,form,asset,credential,search,definition,config}/` | 从 host 搬进来的 |
| 线上契约表 | `sdk/src/link/hostApi.ts` | 62 条核心过程 + 模块表，schema 推类型；`routerFromTable` 手写过程名 0 处；`LocalHostApi` 62 方法 |
| 客户端扁平面 | `sdk/src/server-client/` | 37 条点分→扁平映射，行视图从出参派生 |
| 五个模块包 | `sdk/src/plugins/{guard,handoff,mcp,upgrades,crash}/` | 装才有、不装就没有；四个注册口在 `sdk/src/app/registry.ts` |
| 22 把工具 | `sdk/src/tool/` | 无状态单例，根随 `ctx` 进，无全局可变状态 |
| 素材与出网 | `sdk/src/asset/`、`sdk/src/image/` | `(assetId, endpointId) → fileId` 一张表 + 内存缓存 + 方言同步取，出网零 IO |
| 能力来源三趟 + 三道筛 | `work/w15-assembly`（**未合入主线**） | `Source` 契约、`assembly()`、`host.diagnostics`。这一支停在 rebase 中途 |
| **host 收口** | `work/w11-host-thin` @ `b99a53f6` | `host/src` 6493 → **3308**（已实测）。七个目录的文件全部下沉：配置面 → `sdk/src/config/`、观察者 → `sdk/src/session/HostObserver.ts`、`modules/api/` 的过程实现 → `sdk/src/link/api/`、删会话/项目 → `Sessions.removeAll` / `Workspaces.remove`。扣掉四条已被主线吸收的模块旧副本（1169 行）之后是 **2139 行，`modules/` 只剩 `serve.ts`** |
| 行为尺子 | `ACCEPTANCE.md` | 238 行旧版可见行为，每行带 `reference` 证据与 PRD 落点 |
| 行为缺口账 | `PRD-GAPS.md` | `G1`–`G55` |

## 没做成什么（按致死程度排）

1. **host 的下沉做完了，但没合进主线。** 收尾时主线还有 3306 行业务（`modules/api/` 2032、`observer` 476、`config/` 531、两个 `remove` 144）；这一块已由 `work/w11-host-thin` 搬完（见上表那一行），**只是那一支基点是 `e398cfa2`，落后主线 29 笔，没来得及合并**。要捡就从那条分支起，别从头搬。
2. **cli 一次都没接上。** 所以「旧用户体验还在、用新代码跑起来」这条**从未被验证过**。这是判失败的主因。
3. **装配根停在分支上**（`work/w15-assembly`）。没有它，22 把工具、技能、MCP、subagent 都到不了 agent 手上。

## 已知坑（接手的人会撞）

- **`TRD` 与代码不符三处**：`§4.3` 说"三个 store 后端"（实际只有一个 `SqliteStore`，已订正过一版）；`§3.2` 列了 `AppDeps.fetch`（实际没落，三处仍调全局 `fetch`）；`NAMES.md` 裁定要删的 `UnknownToolHintPlugin` / `AutoRefreshToolsPlugin` 仍在 `sdk/src/agent-plugins/` 且仍从 `sdk/src/index.ts` 导出。
- **能力刷新的三档时机**（`PRD-GAPS` G10）与 `/reload` 交账（G11）没有实现——`AutoRefreshToolsPlugin` 从没装配过。
- **用例覆盖面**：工具用例从 202 条变成 206 条，但有 5 条判据今天没有用例守着（`TODO.md` 第五节列了）。
- **机器只有 2 核**：多个会话并行时跑全量测试必然假红（`fake-llm` 那条 `jsonDelayMs` 曾以 237 秒跑完并超时）。判定红之前先单跑。
- **桌面端不在工作区**：已搬到 `/home/ubuntu/desktop-quarantine-20261210`（远端完好、零未推送）。不要读它，也不要搬回来——`cli` / `agents` 的契约改名是否波及它，本轮未核。

## 丢失的东西（如实记）

- **`work/w2-tools` 与 `work/w15-assembly` 两个 rebase 半成品**：收场时用 `git stash` 保存失败（工作区有未合并路径时 stash 拒绝执行），随后 `git rebase --abort` 丢弃了解冲突的工作。**两条支线自身的提交完整**（`5ff66ce9` / `7c0e63d4`），丢的是"把它们重接到最新主线之上"的那部分体力。
- 其余工作区全部落盘成 WIP 提交，没有别的损失。

## 怎么捡

```bash
# 看某条支线做了什么（哈希见上面那张表）
git log --oneline abd92164..b99a53f6
# 取某个文件
git show b99a53f6:packages/host/src/app.ts
# 从某一条起开新分支
git switch -c resume b99a53f6

# 两轮重构的尖端
git show grave/v2-first-rewrite --stat
```

要先读的三份：`dev-docs/TRD.md`（实现口径）、`dev-docs/PRD.md` + `prd/*.md`（需求）、`ACCEPTANCE.md`（旧版可见行为 238 行）。交接书 15 份在 `.ai-zen/handoffs/`，最新那份是 `20261210-135706.md`。

## 交接待办（没人做完的）

- `dev-docs/ledger/TODO.md`：人类拍板的产品待办 7 条（命令行投递、中转服务器、ACP、用户级记忆、`mcp__server__method`、分层插件、收窄工具面），以及两条要用户拍板的待定（素材缓存上界、目录外的 Anthropic 端点）。
- `REVIEW.md` 末尾那份用例预算账（1430 条逐条打标，`overlap` 22 / `wiring` 30 / `rule` 13 可删）——文件已随文档收敛删掉，内容在 `grave/v3:dev-docs/REVIEW.md`。

## 附录一：v3 的跨仓改名（v4 未沿用，留作参考）

这些是上一轮对线上契约做过的改名。v4 还没定自己的名字，所以下面这些**不是待办**，只是「如果下一轮做出同样的决定，另一侧要跟着改哪里」的现场记录。完整清单在 `grave/v3:dev-docs/ledger/TODO.md`（提交 `3bb3da56`）。

| 改了什么 | 另一侧要改的地方 |
|---|---|
| `AgentState` 第三格 `queued` → `pending` | `cli` 九处：`commands/handlers.ts:298`、`tui/components.tsx:176-177`、两处 i18n 键、三份用例的本地联合类型 |
| `Agent` 的投递口 `send` → `push`、`sendAndWait` → `send` | 线上过程名没变，`cli` 不用跟 |
| 事件名内部改成 `TRD §6.4` 那一套 | 线上仍是旧名，靠 `WIRE_FACTS` 一张表折；要真改得 `cli` 与桌面端一起发 |
| `config.mcp.*` → `mcp.*` 四条 | `cli` 那三个扁平名（`listMcpServers` / `saveMcpServer` / `removeMcpServer`）与三个文件 |
| 粘贴文本 256KB 上限 | 只能在客户端卡，宿主看不见粘贴正文的体积 |
| `@ai-zen/agents-logger` 并入 `agents-sdk/logger` | `cli` 十九处 import（上一轮没做完） |

## 附录二：v3 的未落地坐标（已作废）

上一轮 `TODO.md` 第四节有一张 23 行的表，记着「哪些坐标在仓里打不开、卡在第几步」。那张表是给 v3 的迁移用的；v4 清空重来，坐标全部作废。要看原始表：`git show 3bb3da56:dev-docs/ledger/TODO.md`。
