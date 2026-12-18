# 摘掉 subagent-as-tool：落地报告 + 文档要改的清单

- 2026-12-18
- agents 仓：`fd936b1a`（一笔；配置面 + 工具本体 + `_subagent` 变体 + 契约，拆不开成三笔各自能编译）
- cli 仓：`f58019a`（30 个文件，不含那 5 个别的路在改的文件）
- `dev-docs/**` 一个字没动；下面是清单。

## 一、验收数

- agents：`pnpm test` 全绿 —— core 1 文件 6 条 / relay 2 文件 / sdk **69 文件 496 条**（原 498，删掉 2 条只为子代理建的：`generation.test` ③ 与 `unknown-cells.test` 的 sub-agents 描述）/ host `tsc` 过；`node scripts/contract-freeze.mjs` → ok（core 68 / guard 1 / handoff 4 / mcp 3 / upgrades 1）。
- 契约变了三条（按 §10 先删那三条再 `--write`，diff 里看得见）：
  - `host.diagnostics`：`Rejection.excluded.by` 的枚举少了 `subagent`；
  - `session.update`：少了 `_subagent` 那个变体；
  - `workspace.reload`：`counts` / `available` 的 record 维从四维变三维（`mcps|skills|tools`）。
  名字数仍是 68。
- cli：`tsc --noEmit -p tsconfig.test.json` —— 除 `src/tui/screens/chat.test.tsx`（那 5 个里）报 `subagent-status.js` 找不到 / `_subagent` 不是 `SessionUpdate` 之外，干净。
  - 套件：`74 文件`，`69` 过、`5` 挂，其中 **3 处是别的那条路/前几步留下的，不是这一笔的**：
    - `src/session.test.ts`「打开一段没唤醒的会话…」、`src/stdio.test.ts`「-p 一句话…」—— 期望 `launched[2] === "serve"` 实得 `"app"`（agents 第 5 步起 `ensureHost` 拉的是内部子命令 `app`；cli 那两侧的断言还没跟上）；
    - `src/server-client/host.test.ts` 两条（那 5 个里的，同一件事 + pid 2 个）；
    - `src/tui/config-wizard.test.tsx` 两条（插件那一屏）—— 在干净 HEAD 的 worktree 上、把我这一笔的 cli 改动搬进去跑，**66 条全过**；在本工作树挂是因为那 5 个里的 `src/test-support/clock.ts` / `vitest.config.ts` 正在被别路改。
    - **`src/tui/screens/chat.test.tsx`（那 5 个里的）按你说的跳过、没碰** —— 它 import 了已删的 `src/subagent-status.ts`、还发 `_subagent` 帧（:954/:986/:1050/:1055/:1073/:1101/:1124 一带）。等那一格空出来要删的就是这些断言。
  - `grep -rn "subagent\|sub-agent\|subAgents" cli/src` 除 `chat.test.tsx` 外零命中。

## 二、比施工单多做的（理由同一句「摘干净」，请过目）

- **core 那套子代理机制一并摘了**（你没列，但删掉 `AgentToolLazy` 之后它们没有产出方、是死代码）：
  `Agent.ts`：`SubAgentHookContext` / `SubAgentEntry` / `SubAgentEvent`、钩子 `onSubAgentStart`/`onSubAgentEnd`（含 `DENIABLE_HOOKS`、`HookContext`、`denialDetailOf`）、事件 `sub-agent-start`/`sub-agent-end`、名册 `subAgents`/`subAgentRegistry`/`findSubAgentEntry`、`dispatchSubAgentHook`、各事件载荷上的 `subAgent`/`via` 两格、`DeltaSource` 只剩 `{ message }`；`AgentNS.Message.subAgentUsage` / `Message.subAgentUsage` / `Usage.sumUsage` 里的那一支。**要留 core 的委托边界钩子请说，我单独回退那一块。**
- sdk：`app/events.ts` 的 `agent.subagent.message` 事件与 `Session.ts` 里它的两个分支；`Skills` 的 `subAgent` frontmatter 字段（`discover.ts`）；`skillDeps` 收窄成 `Pick<App,"paths"|"log">`；`Definitions.documentEntries()`（没有读者了）；`bootstrap.ensureDefaultSubAgent` / `Subagent` report 那一格；`definition/fields.ts` 的 `SubAgentFunction`/`subAgentFunctionOf` 与 `DEFINITION_FIELDS` 里的 `"function"`（旧盘上的 `function` 因此变未知格点名）。
- cli：`AgentDefinition.function` 与配置向导里它的编辑器（`fields.ts` / `step-agents.tsx` / `config-editor.ts` 的 `AgentFunction`/`withAgentFunction`/`parseFunctionParameters`）、`agent-tabs.tsx` 整颗与它的用例（它是子代理分页条，`chat.tsx` 的 `activeAgentId`/左右键切页/子代理通知一并删）、i18n 里对应的 10 个词条。

## 三、`dev-docs` 要改哪儿（agents 仓）

- **`TRD.md`**
  - `:198-205`（§5「权限」那三行）：四维 → 三维（去 `subagents`）；`shape = "human" | "child" | "one-shot"`（去 `subagent`）；「一次性 agent 摘掉那六把、subagent 摘掉自己」那半句去掉。
  - `:224`（`Rejection` 形状）：`by: "one-shot" | "child-session"`。
  - `:294`（事件表）：删 `agent.subagent.message` 那一行。
  - `:567`（§17.2 不做）：删掉 `subagent_update（…）` 那一项（ACP 那一格另有一笔 —— 见 `.ai-zen/pm-reports/acp-subagent-update-docs.md`）。
  - `:751`（§20 不注入的三类）：只剩 `child` / `one-shot`。
  - 另外 §11 的钩子表（`onSubAgentStart` / `onSubAgentEnd` 两行，约 `:110-111`）与 §4/§9 里「`function` 那一格」的口径，你在改上一批文档时顺手带掉。
- **`ledger/ACCEPTANCE.md`**：3.11 / 3.12（委派层级的护栏）、5.14（技能 `sub-agent` 标）、5.17（四维 → 三维）、6.35（subagent 也是一种工具）、八节标题与 8.3 / 8.6 / 8.7（子代理分栏/用量）—— 逐条标注「已撤（2026-12-18）」或改写；`prd/03-legacy.md` 那几处引用（`:177` / `:220`）保留为旧版事实即可，`:595` / `:616` / `:644` 的对照照旧。
- **`ledger/CONFORMANCE.md`（10 处）/ `CONTRACT-GAPS.md`（7 处）/ `TODO.md`（4 处）/ `CLI-PORTING.md`（5 处）/ `LESSONS.md` / `PROBLEMS.md`**：逐处点名 `subagent` 的地方按同一句「已撤」处理。
- **`prd/03-legacy.md`（13 处）/ `01-decisions.md` / `02-ai-decisions.md` / `04-session.md` / `06-peer.md` / `10-observation.md` / `13-faq.md` / `PRD.md`**：旧版事实（reference 有 subagent）多数不用动；`prd/06-peer.md` 那两处说的是「子会话就是委派那条路」，正好与这次的方向一致，可补一句「subagent-as-tool 已撤，委派只剩 `create_session`」。

## 四、cli 仓的文档（我只看了一眼，没有动）

`cli/docs/{zh,en}/index.md`、`troubleshooting.md`、`configuration.md`、`interface.md`，`cli/dev-docs/ledger/SESSION-SURFACE.md` —— 这些提到 subagent 分栏/页签/权限维的地方都要跟着删（界面里那一整块没有了）。

## 五、旧数据

用户盘上已有的 `sub-agents/*.json` 与定义里的 `subagents` 维 / `function` 格：不迁移、不归档、不静默 —— 前者不再被读（目录仍在盘上），后两者由「未知格点名」各说一句（`AgentDefinition` 的 `function` 已从认得的格表里去掉；权限三维之外的键 `permissionsIn` 只按三维读、不报）。**没有加迁移。**
