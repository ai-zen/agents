# 「为 ACP 塞进共享过程表的格子」清单（只列不动表）

时间：2026-12-18　作者：T 会话（第 6 笔）　判据：这一格**是不是为了 ACP 才存在**（撤掉它，除了 ACP 没人受影响）

分三档：**A = 认了是为 ACP 加的**（可以撤）／**B = 两边都用**（不是 ACP 专供，不建议动）／**C = 长得像但查下来不是为 ACP**。

---

## A．为 ACP 加的（撤掉只掉 ACP 的那条路）

| # | 格子 | 位置 | 证据 |
|---|---|---|---|
| A1 | `session.create` 的 `systemPrompt` | `session/procedures.ts:131`（注：`input` 里那一格） | 那一处注释自己写着「ACP 的 `session/new` 那一格，那一层只收 `append` 那一档」；judgement 在 `session/Sessions.ts:737`（「协议要的是收不下就报错、**一行都不建**（ACP `session/new` 那一格）」）；ACP 确实传（`acp/agent.ts:328`）。PM 已确认 `cli` 仓一个字没用 |
| A2 | `session.resume` 的 `systemPrompt` | `session/procedures.ts:213`（`input: z.object({ sessionId, systemPrompt? })`） | `session/Sessions.ts:838` 的注释：「`session.resume` 带的那一格 `systemPrompt`：这一处是它唯一的判据（ACP 那层只校形状）」；ACP 传（`acp/agent.ts:462`） |
| A3 | `asset.upload` 的 `sessionId` | `asset/procedures.ts:48-58`（注释：「**后加的，加法**」） | 注释写着「这一段会话的模型指着哪台端点，就用那一台」；ACP 传（`acp/agent.ts:387`）→ **待 `cli` 仓一句话**：它粘贴图片时传不传这一格。传就是不 A3；不传就是 A3 |

## B．两边都用（不是 ACP 专供，撤了会掉 `cli` 仓那一侧的屏）

| # | 格子 | 位置 | 另一边的用途 |
|---|---|---|---|
| B1 | `session.list` 的 `workspaceId` | `session/procedures.ts` `session.list` 入参 | ACP 传（`agent.ts:410`）；`cli` 的会话列表也按项目过滤 |
| B2 | `models.text.list`（整条） | `models/procedures.ts:67` | ACP 只用它拿可选模型清单（`agent.ts:885`，折成 `configOptions` 的候选）；`cli` 的模型屏要它 |
| B3 | `session.update` 的帧形状（`sessionUpdateFrameSchema`） | `session/updates.ts` 全文 | 注释头一句：「变体的字段照 ACP v2 的 `session/update`」—— 它是照 ACP 定的方言，但 `cli` 的 TUI 也读同一批片；撤了 ACP 那一侧就得自己折一次 |

## C．长得像、查下来不是为 ACP 加的

| # | 格子 | 位置 | 为什么不是 |
|---|---|---|---|
| C1 | `session.setModel` 的 `level` | `session/procedures.ts` `session.setModel` 入参 | 注释自己写着是**旧版**那一格（`updateThinkingLevel` 的 `level`），给旧客户端兼容；ACP 走的是 `configChoiceOf`（送的是 `thinkingLevel`，`acp/agent.ts:929`） |
| C2 | `session.history` 的 `after` | `session/procedures.ts` `session.history` 入参 | ACP 只传 `{ sessionId }`（`acp/agent.ts:511`）—— 它自己做重放，不用游标；`after` 是给按游标续读的客户端的 |
| C3 | `form.answer` 的 `answer` 那两档形状 | `form/procedures.ts:35`（`formAnswerSchema`，`form/types.ts`） | 形状只有 `form/types.ts` 一处，`cli` 的表单面板与 ACP 的 `elicitation/create` 返程同一份；不是为 ACP 单造的 |
| C4 | `session.push` 的 `source` / `idempotencyKey` / `priority` | `session/procedures.ts` `session.push` 入参 | `source` 给定时任务（`cron`）那一档、`idempotencyKey` 给重投、`priority` 给急缓；ACP 只送 `content`（`agent.ts:365`） |

## D．不是「入出参那一格」、但确实是 ACP 专属的帧

ACP 自留的扩展位，`session.update` 的线上帧里带下划线前缀（`session/updates.ts:190-191`、`:208-210`、`:359-360`）：

- `_notice`（折成标准 `notice`）与 `_session`（折成 `session_info_update`）—— 只有 ACP 那一层认它们；
- `unknown`（`streamEnded`）—— 只有 ACP 入口会发（对端断开时）。

它们不是过程表上的「入参 / 出参那一格」，撤不撤是另一件事（撤了 ACP 就得自己另找一条路拿通知与运行态）。

---

## 我建议的下一步（等仓主点头再动表）

1. **A1 / A2 撤**（两格 `systemPrompt`）：撤法是**从入参里去掉**，`Sessions.create` / `Sessions.ensureSystemPrompt` 那一层的判据与 `systemPromptOf` 保留（ACP 那一侧改成直调服务之后仍然要用它们）—— 也就是**只掉线上那一格**，不掉能力。
2. **A3 等 `cli` 仓一句话**：不用就一并撤。
3. **B1 / B2 / B3 不动**（两边都在用）。
4. **C 不动**。
5. **D 单说**（撤它会改 ACP 那一侧的折法，不属于「清格子」这一档）。

撤 A1 / A2 会动 `contract-freeze.json`（减两行：`session.create` 与 `session.resume` 的入参各少一格），`pnpm check:contract` 会报「少了名字 / 形状变了」那一档 —— 那一档要人来跑，我不自己跑。
