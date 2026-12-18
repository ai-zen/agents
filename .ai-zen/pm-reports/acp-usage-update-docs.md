# `usage_update` 落点之后 `TRD.md` §17.2 要改的那几处（只列不改）

- 2026-12-18，对应提交：下一条（`acp/usage.ts` 那一笔）
- 本件只列，`dev-docs/**` 由 PM 改。

## 1. 「不做」那一句：删掉 `usage_update` 那一格

现在（`TRD.md:566-567`）最后两个并列项：

> …、自定义重放游标、`systemPrompt` 的 `override` 模式、`usage_update`（`used` 与 `cost`
> 我们没有那个事实）、`subagent_update`（我们的子代理不是 ACP 的子会话）。

把 **`usage_update`（`used` 与 `cost` 我们没有那个事实）** 那一项删掉，只留 `subagent_update`
（它另有一笔在改）。「不做」那一列最后应该是：…自定义重放游标、`systemPrompt` 的 `override` 模式、
`subagent_update`（……）。

## 2. 「做」那一列：加一颗 `usage_update`

建议加在「出站：……」那一颗后面（与它讲的是同一类：把宿主那一条事实折成 ACP 标准变体）：

> - `usage_update`：一轮结束（宿主在批尾发的那一片 `state_update`：`state: "idle"` 且带 `stopReason`）时报一次；
>   `used` 是那一轮最后一次请求的 `prompt_tokens`（`AgentNS.Usage` 那一格，原样：不扣缓存、不拿 `total_tokens` 顶）、
>   `size` 是这一段模型声明的 `contextWindow`（模型那一行没写那一格就不发 `size`）；`cost` 不发（这一侧没有价目
>   那个事实 —— ACP 的省掉是「保持上次」，不是零）。两轮之间 `used` 与 `size` 都没动就不重发同一份。
>   落点：`packages/sdk/src/acp/usage.ts`（`UsageStates` / `promptTokensIn` / `turnEndedIn` / `contextWindowOf`）+
>   `acp/agent.ts` 的 `announceUsage`（在 `_session` 那一片的 `config_option_update` 之后补）。

## 3. 顺带：`TRD.md:558` 有一行残句

「`contract-freeze.json` 跟了那两行）。」这一小行 Lone 在 `Sessions.resume` 那颗 bullet 的末尾（上一笔撤表时
留下的），读起来是半句 —— 建议删掉。
