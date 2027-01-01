# Changelog

## [Unreleased]

5.0 turns an agent from a call you make into a resident assistant you talk to.

4.5 ran one turn when asked and handed the answer back. 5.0 keeps the agent alive: messages go
into its inbox and it works through them in order; you can close what it accepts or what it says,
stop the turn it is running, and pick up later with the same history. Everything that happens —
messages, the request, the tool calls, the streamed answer, a finished turn, a gate that refused —
can be observed, and a hook can refuse a turn or a tool call by returning the sentence the model
reads.

The kernel no longer carries a provider's client: a model is a small contract any provider can
satisfy, a request is provider-neutral (output cap, reasoning level, temperature, stop), reasoning
is structured, an answer records which model wrote it, and the state is only working, pending or
idle. One error type with five codes covers every failure. The built-in sub-agent tool is gone:
delegating to another session is the host's job now. An interruption is data, not a rollback: one
`aborted_strategy` decides whether the round the user interrupted is kept in the next request — the
answer keeps what the model had already said, and a tool call left without a result gets one
carrying `aborted_reason` (by default `the user interrupted the session`) — or dropped whole; a half-typed tool call that
could never be sent is taken out instead of being sent.

### 💥 The 2.0 naming pass

- Every field on an in-memory object, a persisted row, a tRPC payload and a settings key is `snake_case`; functions, methods, local variables, type names and event names keep their camelCase / PascalCase / kebab-case forms.
- The state vocabulary is one set of three words — `working` / `pending` / `idle`, exported as `AGENT_STATES`; there is no second spelling for the session update stream.
- `reasoning_level` is the single thinking-level name: the `level` alias is removed and the error codes are `reasoning-level-invalid` / `reasoning-level-unavailable`.
- `AgentNS.InboxEntry.created_at` is milliseconds since the epoch (`Agent.restore` validates it as a number).
- `Aborted.ts` exports the interruption helpers (`toolCallsOf`, `callKeyOf`, `resultKeyOf`, `owedToolCalls`, `owesToolResults`, `madeResult`) so core, the SDK and clients share one definition of an interrupted round.
- `fromOpenAI` is removed: a model is a provider-neutral contract, not an OpenAI client wrapper.

### 5.0 API cleanups

- Event payloads carry only the fields they describe: `Stamp` (`seq` / `at`), the state events' `from` and the `denied` detail are gone; an observer that throws is logged with `console.error` (`observer-failed` is gone); `message-finished` is gone (`message-changed` covers every status change); `delta` carries `answer` instead of `source: { answer }`. The inner-loop answer is named `answer` across hooks and events (`request-open`, `response-finished`, `request-error`, `failed`, `delta`, `inner-loop-start` / `inner-loop-end`), and `request-failed` is renamed `request-error`.
- A message's `content` has only two section kinds, `text` and `asset` (`AssetSection`, `type: "asset"`); `ImageUrlContentSection`, `FileContentSection` and the `image_url` accumulation in `applyChunk` are gone. `inboxEntryMessage` copies the entry's body, `source` and `created_at` as they are and writes no provenance note into the content.
- One lifecycle state (`fresh` / `running` / `stopping` / `stopped` / `killed`) replaces the `started` / `stopRequested` / `killed` flags; a one-shot agent accepts more than one delivery, and no event is suppressed after death.
- `UnknownToolContext` carries `signal`; core error strings and the default `aborted_reason` are English (`the user interrupted the session`).
- `MessageSource` is a closed set of kinds: `user`, `agent`, `tool` (results pushed by the async-task and MCP-task tools) and `system`; channel or identity goes in `label`.

### Governance cleanups

- The `Tool` interface drops `requires` and `requiresModelInput`: whether a tool is available is decided by the SDK's assembly metadata (the source `Candidate`s), so the kernel's `Tool` is again only `name` / `description` / `parameters` / `call`, and `ToolDeclaration` keeps being the pick of the first three.
- `Message.Assistant` and `Message.Function` are deleted; `Message.System` / `Message.User` / `Message.Tool` remain the factories.
- `owedToolCalls` in `Aborted.ts` is no longer exported — it is an internal helper now, and `reconcileAborted` / `owesToolResults` are the public entries.

## [4.5.5] - 2026-11-09

> One new event, added because a round of parallel tools is otherwise unobservable from the
> outside. Tools in one round run under `Promise.all`, and `finally` is emitted once, after the
> whole round settles — so "the `edit` call already came back, only `exec` is still running" was
> a state no consumer could see. Any UI that says _what it is waiting for_ was therefore forced
> to name the whole set.

### ✨ Added — `tool-call-end`

- Emitted once per tool call, the moment its result is final (`completed` / `error` /
  `aborted`), so in a parallel round whichever tool finishes first emits first.
- Payload is `ToolCallEndContext`: `{ agent, toolCall, result }`. `result` is the finalized
  `role: "tool"` message, so listeners do not have to look it up in `agent.messages`; its
  `status` is the **clamped** value (a tool that finished after `abort()` reports `aborted`, not
  `completed`).
- Emitted from the single result-finalizing point inside `handleToolCall`, so every branch —
  rejected by a plugin, argument parse failure, unknown tool, normal return, thrown error — is
  covered by one call site.
- It is a plain event, not a hook: there is no `onToolCallEnd`, and nothing can be short-circuited
  after execution. It pairs with `tool-call` (the fact-event of `onToolCall`, emitted *before*
  execution).

### 🧪 Tests

- Two new cases in `Agent.test.ts`: a parallel round where the fast tool reports while the slow
  one is still running (proving per-tool granularity), and an aborted tool reporting `aborted`
  rather than `completed`.

## [4.5.4] - 2026-11-03

> Two state bugs that only bite "normal usage", both found by a code review of the
> SDK above this package.
>
> `send()` used to hand back a `messages` snapshot taken *before* `onAfterSend`,
> which is the exact hook the docs (and the SDK's own migration plugin) use to swap
> the conversation. So a migration replaced `messages`, and the caller still saved
> the old session.
>
> `lastUsage` was a second copy of a fact that already lives on the messages. After
> a migration replaced them, the copy went stale and the context guard killed the
> fresh session with the old, oversized usage.

### 🛡️ Fixed — `send()` returns the messages *after* `onAfterSend`

- `send()` now ends with `await this.run(ctx); await dispatchHook("onAfterSend",
  ctx); return this.messages;`. Previously it captured `const result = await
  this.run(ctx)` first, dispatched the hook, and returned `result` — a snapshot
  taken before any plugin could replace the array.
- `run()`'s only exit has always been `return this.messages`, so the promise
  shape and identity are unchanged for every caller that does not replace
  `messages` in a hook.

### 🛡️ Fixed — `lastUsage` is a read-only derived value

- The `lastUsage?: AgentNS.Usage` field and the `this.lastUsage = usage` write in
  `parseStreamData()` are gone. The usage was already pinned onto the assistant
  message (`receiver.usage`) — the same fact, stored twice, and the copies could
  diverge.
- `get lastUsage()` now scans `messages` backwards for the most recent assistant
  message that is not `omit` and carries `usage`. No setter: assignment throws
  `TypeError`, which is intended — nothing should be patching usage data to steer
  another component. Components that must step aside (a context guard during a
  handoff turn, say) should expose their own "suspended" switch and decide for
  themselves.
- Behaviour that follows: replacing `messages` (migration, `prune`) makes
  `lastUsage` reflect the new conversation immediately, with no cleanup call.

### ✅ Tests

- `Agent.test.ts`: `send()` returns the post-hook `messages` (a plugin replaces
  them in `onAfterSend`); `lastUsage` follows a replaced `messages`; it skips
  `omit` messages and messages without `usage`; assigning to it throws.
- Existing `lastUsage` assertions were kept as-is: they assert the same values,
  and passing them confirms the getter is a faithful replacement for the field.
- Core suite: **154 passed, 17 skipped** (integration tests need an API key).

## [4.5.3] - 2026-10-27

### ✨ Added

- **`abortedMessageStrategy` on `AgentContext` (default `"drop"`)** — controls what happens to an assistant message that `abort()` cut off mid-stream. Previously such messages kept `status: "aborted"`, and `formatHistory()` only lets `undefined | "completed"` through, so everything the model had already produced — `reasoning_content` and `content` alike — was dropped from the next request. The model started over as if it had never spoken, while the user still saw the half-finished sentence on screen.
  - `"drop"` (default): unchanged behaviour — aborted messages stay out of the history.
  - `"keep"`: an aborted assistant message that actually produced something (`content`, `reasoning_content`, or a non-empty multimodal content array) is restored to `completed`, so the model can pick up where it left off on the next turn.
  - Messages carrying `tool_calls` / `function_call` are **not** handled here — they remain with `reconcileAbortedToolRounds()` / `abortedToolRoundStrategy`, which must keep each round all-in or all-out to satisfy the "N tool_calls ⇒ N results" server constraint. Aborted messages that produced nothing at all, and messages already marked `omit`, are left untouched.
  - Applied inside `run()` right after `reconcileAbortedToolRounds()`, via the new exported helper `reconcileAbortedMessages()` (new module `AbortedMessages.ts`).

### ✅ Tests

- New `AbortedMessages.test.ts` (9 cases): `drop` leaves the status untouched; `keep` restores `completed` and preserves both `content` and `reasoning_content`; reasoning-only messages are kept; empty / whitespace-only messages are still dropped; tool-call messages are skipped; `omit` messages are not revived; multimodal content arrays count as content; idempotency; completed / pending messages untouched.
- `Agent.test.ts`: 2 end-to-end cases — a stream that emits reasoning + content and then hangs is aborted; with `keep` the partial assistant appears in `formatHistory()`, with `drop` it does not (while the message object still holds the text for the UI to render).
- Core suite: **150 passed, 17 skipped**.

## [4.5.2] - 2026-10-22

### 🐛 Fixed

- **Framework-owned request fields can no longer be overridden by `modelConfig`** — the request body used to be built as `{ model, messages, tools, stream, stream_options, ...this.modelConfig }`, i.e. the model parameters were spread **last**, so a `modelConfig` (which comes from user-editable `Model.defaultParams` / `AgentDefinition.modelParams`) containing any of those keys would silently win. The worst case is `stream: false`: it disables streaming while the caller still expects an async iterable, taking the whole round down. The spread order is now reversed — `...this.modelConfig` first, then the framework contract — so `model` / `messages` / `tools` / `stream` / `stream_options` are always authoritative, while every non-contract key (`temperature`, `top_p`, `reasoning_effort`, vendor-specific `thinking`, …) still passes through untouched.

### ✅ Tests

- `Agent.test.ts`: 3 cases — non-contract keys still pass through; contract keys in `modelConfig` are ignored (`model` stays the Agent's own, `stream` stays `true`, `stream_options` stays `{ include_usage: true }`, `tools` stays `undefined` when none are registered, `messages` is never emptied); with no `modelConfig` the body contains exactly the framework fields. Core suite: **139 passed, 17 skipped**.

## [4.5.1] - 2026-10-14

### 📄 Docs

- **Documented the aborted-tool-round options on `AgentContext`** — the `AgentContext` interface and constructor signature in `docs/zh/core.md` and `README{,.zh}.md` omitted `abortedToolRoundStrategy` / `abortedToolRoundReason` (introduced in core 4.3.1). They are now included, along with a new "aborted tool rounds" section explaining what `reconcileAbortedToolRounds()` does (it keeps each `tool_calls` assistant and its results **all-in or all-out**) and the two options (defaults `"fill"` / `"用户中断了会话"`). Docs-only; no runtime change.

## [4.5.0] - 2026-10-14

### ✨ Added

- **`AgentNS.Message.subAgentUsage` — per-message delegated token usage** — a tool message now carries the aggregate token usage of any **internal delegation** it performed (e.g. a sub-agent). The delegation path (`AgentTool` / `AgentToolLazy`) stamps it at the `onSubAgentEnd` boundary: `ctx.resultMessage.subAgentUsage = sumUsage(subAgent.messages)`. Because a sub-agent's *own* tool messages already carry their delegations, the fold is recursive — a grandchild sub-agent's usage is included automatically, with no double-counting. This keeps `usage` single-meaning (a message's own response) while making sub-agent cost **durable** (persisted with the conversation, not an in-memory counter) and recountable across sessions. The default SubAgent definition denies `subagents`, so nesting is opt-in.
- **`sumUsage(messages)` exported from `@ai-zen/agents-core`** — the canonical way to total a message list: it sums both `usage` and `subAgentUsage`, so callers cannot forget the delegated part.

### ✅ Tests

- `Usage.test.ts` (5 cases) for `sumUsage` / `addUsage`; `Message.test.ts` covers the new field; `AgentTool.test.ts` adds a real **nested** delegation (parent → child → grandchild) asserting the parent's tool message folds in the grandchild's usage. Core suite: **136 passed, 17 skipped**.

## [4.4.0] - 2026-10-14

### ✨ Added

- **`AgentNS.Message.usage` — per-message token usage** — the token usage of the API response that produced an assistant message is now stamped onto that message (mirrored from `Agent.lastUsage`, written by the final stream chunk). This makes usage **durable and per-round**: it persists with `agent.messages` (conversation archives, agent definitions) and lets consumers sum it across a session for the billing-accurate cumulative consumption (each request resends the full history, so the sum of `prompt_tokens` is the real total). `lastUsage` is unchanged and still means "the most recent response" — used by `ContextGuardPlugin` / `AutoMigratePlugin` for the current-context / threshold check. Only assistant messages carry it; `formatHistory()` keeps its explicit field whitelist, so `usage` is never sent to the model

### ✅ Tests

- `Message.test.ts`: `usage` round-trips through the constructor and is absent by default
- `Agent.test.ts`: a single round stamps `usage` onto the assistant message (identical to `lastUsage`); a multi-round tool call assigns each round's usage to its own assistant message, and the sum equals the cumulative total

## [4.3.2] - 2026-10-13

### 💥 Breaking Changes

- **`IndexedSearchTool` tool name renamed `indexedSearch` → `indexed_search`** — part of a cross-package effort to unify every LLM-facing tool name on `snake_case`. Since a tool name is the API contract the model sees and is matched **verbatim** by the permission system, any `permissions.allow` / `deny` entry, skill `allowed-tools` token or prompt that names this tool must switch to `indexed_search`. The SDK built-in tools are renamed in the same release — see `@ai-zen/agents-sdk` `1.0.0-alpha.5`.

## [4.3.1] - 2026-10-13

### 🔧 Fixed

- **Interrupted parallel tool rounds are now reconciled as a whole** — `abort()` marks each in-flight message as `Aborted` individually and `formatHistory()` filters by status independently, so neither treated a tool round as a unit. During a parallel tool call that got interrupted, the assistant message carrying `tool_calls` could be dropped while some already-completed tool results were kept — leaving `role:"tool"` orphans with no parent call (or the reverse: fewer results than calls), both rejected by the server. `Agent.run()` now calls the new `reconcileAbortedToolRounds()` once the inner loop has settled (after the `while` loop, before `onInnerLoopsEnd`), keeping each `tool_calls` assistant and its results **all-in or all-out**. Only rounds containing an `Aborted` message are touched; `Error` semantics (e.g. `allowJsonParseError=false`) are unchanged

### ✨ Added

- **`abortedToolRoundStrategy` / `abortedToolRoundReason` on `AgentContext`** — new options (defaults `"fill"` / `"用户中断了会话"`) deciding how an aborted round is reconciled:
  - `fill` — keep the whole round: restore the assistant to `Completed` and backfill a reason for unfinished/missing results
  - `drop` — drop the whole round: neither the assistant nor its results are sent to the model
  Consumers switch behaviour with a single assignment (`agent.abortedToolRoundStrategy = "drop"`), with no change to SDK/CLI constructor signatures
- **`reconcileAbortedToolRounds()` and the `AbortedToolRoundStrategy` type are now exported from `@ai-zen/agents-core`**

### ✅ Tests

- Added `AbortedToolRounds.test.ts` (7 cases, reconciliation matrix) and 2 end-to-end cases in `Agent.test.ts`. Core suite: **126 passed, 0 failed, 17 skipped**

## [4.3.0] - 2026-09-28

### ✨ Added

- **`AgentToolLazy.messages` is now optional** — when omitted, the initial messages are decided entirely by the `buildAgent` callback instead of being overwritten by a constructor-supplied template. This serves tools whose initial messages depend on runtime arguments (e.g. a skill sub-agent whose system prompt is the SKILL.md content selected by a `skill_id` argument). The `{{key}}` template path is unchanged: pass `messages` and the parsed arguments are injected exactly as before. The "last message must be `User`" validation now applies **only** when `messages` is provided

### 🔧 Changed

- **Redundant `Assistant` placeholder removed from `AgentToolLazy.exec`** — `Agent.run` already appends (or reuses) a pending `Assistant` receiver at the top of each inner loop, so the extra `agent.append(Message.Assistant())` was a no-op. `AgentTool` had already dropped the same line

### ✅ Tests

- Core suite: added 2 `AgentToolLazy` cases — messages omitted (initial messages supplied by `buildAgent` are preserved) and constructor validation (omitted → no last-message check; provided → still requires a trailing `User`)

## [4.2.0] - 2026-09-28

### 💥 Breaking Changes

- **Sub-agent events renamed, aligning the phase naming** — `sub-agent` → **`sub-agent-start`**, so the pair now reads `sub-agent-start` / `sub-agent-end`, consistent with the existing `inner-loop-start` / `inner-loop-end` and `inner-loops-start` / `inner-loops-end` phase pairs. Consumers doing `agent.events.on("sub-agent", …)` must rename the event
- **Sub-agent payload reshaped to distinguish host from child** — the payload changed from `{ agent, ctx }` to `{ agent, subAgent, toolCallContext }`, where `agent` now means the **host (main) agent** — consistent with every other context type in the library — `subAgent` is the child instance, and `toolCallContext` is the tool call that triggered the delegation. Previously the single `agent` field meant the *child*, which contradicted the naming used by `SendContext` / `ToolCallContext`; destructuring consumers must update

### ✨ Added

- **`onSubAgentStart` / `onSubAgentEnd` blocking plugin hooks** — the sub-agent delegation boundaries became first-class hooks dispatched through the single `dispatchHook` entry, so event listeners and plugins receive the **same `SubAgentContext` instance** (previously these were orphan events emitted directly by the tools, unreachable from plugins):
  - `onSubAgentStart` fires after the child agent is fully constructed (arguments injected) and immediately before it runs. Returning a string **rejects the delegation**: the child never runs, the string is returned to the LLM as the tool result, and the conversation continues to the next round — the same semantics as `onToolCall`
  - `onSubAgentEnd` fires after the child finished all rounds (including multi-round `tool_calls`), inside `finally`. Returning a string only short-circuits subsequent plugins (the child has already run, so it cannot be undone) — the same semantics as `onAfterSend` / `onInnerLoopEnd`
  - Both hooks receive `SubAgentContext = { agent, subAgent, toolCallContext }`, giving consumers the injection point for delegated work — e.g. inspecting the child before it runs, or plugging a guard into `ctx.subAgent`. Core still ships **no** token cap, no round cap and no timeout; whether and how to guard cost remains a consumer decision
- **`SubAgentContext`** type, and `dispatchHook` is now **public** (the delegation hooks are dispatched by the calling tool on the host agent)

### 🔧 Changed

- **Delegation timing unified across both tools** — `AgentTool` used to broadcast *before* argument injection while `AgentToolLazy` broadcast *after*; both now dispatch after the child is fully constructed, immediately before `run()`
- Hook name ↔ event name mapping is mechanical again: `onSubAgentStart` ↔ `sub-agent-start`, `onSubAgentEnd` ↔ `sub-agent-end`

### 📄 Docs

- Hook tables, event listings and flow docs updated in `packages/core/README.md` / `README.zh.md`, `docs/zh/core.md` / `docs/en/core.md`, and `packages/sdk/docs/sdk-design.md` (§14)

### ✅ Tests

- Core suite: **115 passed, 17 skipped** (was 108 passed) — added 4 `AgentTool` delegation-boundary cases (host/child payload identity, rejection without running the child, plugin short-circuit order, `onSubAgentEnd` semantics) and a **new `AgentToolLazy.test.ts`** with 3 cases (that path previously had no direct test)
- SDK suite re-checked green: **461 passed, 6 skipped** — zero regressions

## [4.1.0] - 2026-08-27

### 💥 Breaking Changes

- **`AgentNS.Message.id` is now required** — the message identifier is no longer optional at the type level. Every `Message` instance is created with an id (auto-generated by the constructor via `Message.System` / `Message.User` / `Message.Assistant` / `Message.Tool` / `Message.Function`, or preserved from an externally supplied `id`), so a plain object literal `{ role, content }` assigned to a `Message` / `Message[]` will now fail to compile. This guarantees every message carries a **stable id**, which is the anchor used by event-driven consumers (streaming in-place replacement, tool-result de-duplication, single-message operations). `formatHistory` still emits a slim allowlist object (without internal fields) for the model request, unaffected by this change
- **Broken consumers must construct messages via the `Message` factory methods** — any code that previously built messages as bare object literals must switch to `Message.System(...)` / `Message.User(...)` / `Message.Assistant(...)` etc. This surfaces at compile time so no runtime "missing id" ambiguity remains. The SDK is updated accordingly: `TaskMigrationService.createPostMessages()` returns a `Message.User`, and the default agent / sub-agent definitions build their messages with `Message.System` / `Message.User`

### ✅ Tests

- Core suite re-checked green. SDK suite updated and green (plain object-literal messages replaced by `Message` factories)

## [4.0.0] - 2026-08-14

### 💥 Breaking Changes

- **Request layer removed — the agent now runs directly on the official OpenAI SDK** — the entire in-house request abstraction is gone: `Endpoint` / `Endpoints/*` (OpenAI / AzureOpenAI / CommonEndpoint / Zhipu), `Model` / `Models/*` (ChatGPT / TextEmbeddingAda002_2 / ZhipuImage and the three abstract model classes), and `Files/DeepSeekFiles`. `Agent` now depends on the `openai` npm package and calls `client.chat.completions.create(...)` (streaming) directly. Any OpenAI-compatible vendor (DeepSeek, Zhipu BigModel, etc.) is supported via `baseURL`
- **`Agent` / `AgentContext` / `AgentTool` constructor signature changed** — `{ model, model_config }` (a model object) is replaced by `{ client, model, modelConfig? }`: `client` is an `openai` SDK instance, `model` is the model name string sent to the API. `modelConfig` is spread into the request body (including vendor-specific fields such as DeepSeek `thinking`)
- **RAG and the retrieval stack removed** — `Rag`, `Rags/EmbeddingSearch`, `KnowledgeBase`, `VectorDatabase` and `EmbeddingModel` / `TextEmbeddingAda002_2` are deleted; the `rag` field and the `send()` rewrite hook are gone. Retrieval is left to tools (e.g. `IndexedSearchTool`) rather than implicit prompt rewriting
- **Capability flags removed** — `IS_SUPPORT_FUNCTION_CALL` / `IS_SUPPORT_TOOLS_CALL` / `IS_SUPPORT_IMAGE_CONTENT` are gone; `formatTools()` always emits modern `tools` (+ `strict: true`, `tool_choice: "auto"`)
- **Naming unified to camelCase for internal identifiers** — `ToolCallContext`: `parsed_args`→`parsedArgs`, `result_message`→`resultMessage`, `is_prevent_default`→`isPreventDefault`, `parse_error`→`parseError`; `model_config`→`modelConfig` (protocol fields such as `tool_calls` / `finish_reason` stay snake_case)
- **`Message.raw_content` and `Message.rewrite()` removed** — they only backed the deleted RAG rewrite flow; with RAG gone they had no remaining consumers (dead code removed per Occam's razor)

### ✨ Added

- **Plugin system promoted from SDK to core** — `AgentPlugin` (`onInit` / `onBeforeSend` / `onAfterSend` / `onInnerLoopStart` / `onInnerLoopEnd` / `onInnerLoopsStart` / `onInnerLoopsEnd` / `onToolCall` / `onUnknownTool`) and `SendContext` now live in core; `Agent.use(plugin)` / `Agent.init()` are built-in, so sub-agents (via `AgentTool`) get plugin behavior too. `onToolCall` runs user hooks then plugin hooks (any string short-circuits to reject)
- **Unified hook dispatch (`dispatchHook`)** — every hook goes through a single entry: it first emits a **non-blocking** kebab-case event (`before-send` / `after-send` / `inner-loop-start` / `inner-loop-end` / `inner-loops-start` / `inner-loops-end` / `tool-call` / `unknown-tool`), then **blockingly** invokes plugins in registration order. All hooks return `HookResult = string | void | Promise<string | void>` — a string short-circuits (reject / interrupt / provide a result per hook semantics), `undefined`/`void` passes through. The Agent keeps a **simple built-in unknown-tool hint** (`defaultUnknownTool`, now private); smarter hints come from the `onUnknownTool` plugin, with `undefined` falling back to the built-in hint
- **Vision image input types** — `ImageUrlContentSection.image_url.detail` (`"low" | "high" | "original" | "auto"`) and `FileContentSection` (`{ type: "file", file_id? / file_data? / filename? }`) in `AgentNS`
- **`Tool.exec` returns `AgentNS.MessageContent`** — a tool may now return either a plain string or an array of content sections (e.g. `image_url` / `file` blocks), letting a tool hand structured/multimodal content back to the model (e.g. an image). `CallbackTool` / `CodeTool` / `AgentTool` / `AgentToolLazy` pass content-section arrays through untouched

### 🗑 Removed

- Dependencies dropped: `@ai-zen/node-fetch-event-source`, `@ai-zen/async-queue`, `jose`. New dependency: `openai`

### ✅ Tests

- **Core suite: 124 passed** — `Agent.test` rewritten to mock the `openai` client (fake streaming `create`), including new plugin-mechanism tests (use/init, before/after send, per-round hooks, plugin `onToolCall` rejection); `integration.test` (real DeepSeek API via the official SDK) now green including the previously-failing `preventDefault` case (`callback(this)` → `callback(_args, ctx)`); request-layer / RAG tests deleted

## [3.4.0] - 2026-08-14

### ⚠️ Breaking

- **`Tool` base class slimmed down — no longer requires passing `function` / `type` via its constructor** — the `Tool` constructor is removed entirely; `type` now defaults to `"function"`, and `function` becomes a field declared by the base class but **assigned by each subclass** (via a class-body field or `this.function = ...` in its own constructor). `exec(ctx)` remains the only abstract method. Subclasses extending or implementing `Tool` must now own their `function` definition themselves
- **`CallbackTool` callback no longer bound via `this` injection** — the callback signature changed from `(this: ToolCallContext, parsed_args)` to `(parsed_args, ctx: ToolCallContext)`. `Tool.exec` now calls `this.callback(ctx.parsed_args, ctx)` explicitly instead of `this.callback.call(ctx, ...)`. Consumers previously relying on `this` (e.g. `this.agent`, `this.signal`, `this.preventDefault()`) must read them from the second argument `ctx` instead
- **`AgentToolLazy.buildAgent` no longer bound via `this` injection** — its signature changed from `(this: ToolCallContext, parsedArgs)` to `(parsedArgs, ctx: ToolCallContext)`. Use `ctx.agent` (instead of `this.agent`) to access the parent Agent

### 🛠 Optimized

- **Tool definition now lives with its implementation (`function` colocated with `call`/`exec`)** — instead of passing a separate `function` object through the base constructor, each tool now declares its own `function` definition next to its business logic (`call`), keeping the definition and implementation together and eliminating the redundant two-place maintenance
- **Sub-agent tools honor the execution abort signal** — `AgentTool` and `AgentToolLazy` now listen for `ctx.signal` and call `agent.abort()` on the child agent when it fires, letting a long-running sub-agent be stopped when the parent tool call is aborted

### 🗑 Deprecated

- **`CodeTool` marked `@deprecated`** — string-code tools (defined via `new Function`) lack type safety and clear parameter mapping. Prefer `CallbackTool` (typed closure) or a custom `Tool` subclass. Kept for backward compatibility, not deleted

### ✅ Tests

- Updated `Tool.test.ts` to the new contract (subclasses provide `function` via a class-body field or `this.function = ...`); updated `CallbackTool` / `Agent` / `AgentContext` tests for the explicit ctx parameter and the redeclared `Tool` field; added a sub-agent abort-linkage test. Core suite: **198 passed**, **17 skipped**

## [3.3.1] - 2026-08-13

### ♻️ Refactored

- **`innerLoopTasks` split into dual-set semantics** — added `innerLoopsTasks` (all tasks of one `send` group: every round's assistant plus each tool result, kept for the whole run and cleared when `run()` ends, for whole-group tracking) and `innerLoopTasks` (current in-flight round tasks: recorded at inner-loop start, cleared on completion). `abort()` now only targets the **current round's active tasks** and no longer marks already-completed rounds as Aborted
- **Assistant placeholder uniformly appended at each inner-loop start** — `send()` no longer manually calls `append(Message.Assistant())`; `run()` checks the last message at the start of every inner loop and appends a Pending Assistant if absent, making `run()` self-contained whether called from `send()` (ending in User) or manually. The next round after tool calls is handled the same way at the next inner-loop start. `AgentTool` also drops its manual append. The strict "last message must be Assistant / must be Pending" validation is removed (replaced by auto-append); an empty message list still throws
- **Removed unused `Message` import in `AgentTool`**

### ✅ Tests

- **Added abort / dual-set / auto-append tests** — abort only affects the current round (completed rounds stay Completed); `innerLoopsTasks` keeps the whole group while `innerLoopTasks` only keeps the current in-flight round and both are cleared after `run()`; `run()` auto-appends Assistant for message lists ending in User or a completed Assistant. Test suite now at **215 tests**

## [3.3.0] - 2026-08-14

### ✨ Added

- **`onToolCall` blocking interception hook** — fired before every tool call execution. Returning a string rejects the tool: it is **not executed**, and the string (rejection reason) is returned to the LLM as the tool result while the conversation continues to the next round; returning `undefined` allows execution. The `ctx` received by the hook is the **same `ToolCallContext` instance** passed to `Tool.exec(ctx)`
- **New `ToolCallContext` fields** — `tool_call` (unified tool call shape; legacy `function_call` is wrapped as an id-less `{ function }`), `tool` (the matched registered tool, `undefined` if not registered), `signal` (abort signal for this tool execution; fires on `abort()`, tools can listen to truly interrupt)
- **`FunctionCallContext` backward-compatible alias** — `FunctionCallContext` is exported as a deprecated alias of `ToolCallContext` (the same class): old code importing it keeps working with `new` / `instanceof` / type annotations; new code should use `ToolCallContext`

### ♻️ Refactored

- **`FunctionCallContext` unified into `ToolCallContext`** — a single class now spans **interception decision → execution**: the same instance is passed to both the `onToolCall` hook (pre-execution interception) and `Tool.exec(ctx)` (actual execution); the old `onToolCall` interface was merged into the class. `function_call` is retained as a compatibility field equal to `tool_call.function`, so existing tool implementations (`ctx.parsed_args`, `this.function_call.name`, `preventDefault()`) keep working unchanged
- **`ToolCallContext.toolCall` renamed to `tool_call`** — snake_case for consistency with `function_call` / `parsed_args`

### 🔧 Changed

- **`ToolCallContext` constructor now takes `tool_call`** (with optional `tool`) instead of `function_call`; JSON argument parsing happens in the constructor, and with `allowJsonParseError=false` an invalid payload throws before the interception hook (the tool is marked `Error` without passing the hook)

### 📄 Docs

- **README / README.zh updated** — added an `onToolCall` hook section, rewrote the `ToolCallContext` section (field table + interception → execution semantics), and updated the conversation-flow diagram
- **Root README / README.zh updated** — `ToolCallContext` API table description now reads "unified tool-call context spanning interception → execution"

### ✅ Tests

- **Added `onToolCall` hook tests** — reject → tool not executed → reason returned to the LLM → continues to the next round; allow → normal execution; the hook and `Tool.exec` receive the **same instance**; parallel tool calls are intercepted independently
- **Added `ToolCallContext` tests** — unified `tool_call` + compatibility `function_call` fields; `FunctionCallContext` alias equivalence (`=== ToolCallContext`, constructible / `instanceof` / type annotation). Test suite now at **212 tests**

## [3.2.1] - 2026-08-13

### 📄 Docs

- **README translated to English** — the main `README.md` is now English-first, with the original Chinese content preserved as `README.zh.md`; the license statement was corrected from ISC to MIT
- **Package metadata standardized** — added an English `description` to `package.json`

## [3.2.0] - 2026-08-03

### ✨ Added

- **`inner-loops-start` / `inner-loops-end` events** — start/end events for a whole group of inner loops (one `send`, including multiple rounds of tool calls); each fires once per `send` and carries the current complete `messages`. Distinguished from the per-round `inner-loop-start` / `inner-loop-end` by the plural form: subscribers get both the "user + assistant placeholder ready" and the "full result" timing
- **`onInnerLoopsStart` / `onInnerLoopsEnd` async hooks** — correspond to the events above by name; awaited before/after the whole group of inner loops respectively (the per-round counterparts are `onInnerLoopStart` / `onInnerLoopEnd`)

## [3.1.0] - 2026-07-26

### ✨ Added

- **`Message.id` field** — unique message identifier, auto-generated in the constructor (prefers `globalThis.crypto.randomUUID`; falls back to timestamp + random in legacy environments without crypto, compatible with both Node.js and Web). The id stays stable for the lifetime of an instance: in-place mutation during streaming keeps the same object, `JSON.stringify` persistence carries it automatically, and it survives read-back. At the interface level `id` is optional (the slim allowlist object sent to the model by `formatHistory` excludes internal fields; types remain compatible)

### 🔧 Changed

- **`Message.rewrite` parameter type changed from `Message` to `AgentNS.Message`** — the method only reads/writes `content`/`raw_content`, depending on the interface rather than the implementation class, eliminating the type mismatch where slim objects could not be passed to `rewrite`

## [3.0.1] - 2026-07-26

### ♻️ Refactored

- **`CallbackTool` now `extends Tool` instead of `implements Tool`** — inherits the `Tool` abstract class and delegates to `super()` in the constructor, ensuring `toBeInstanceOf(Tool)` passes

### ✅ Tests

- **Integration test model name updated** — `deepseek-chat` → `deepseek-v4-flash`

## [3.0.0-alpha.1] - 2026-07-19

### 💥 Breaking Changes

- **Renamed the `onBeforeSend` hook to `onInnerLoopStart`** — more clearly expresses the hook's semantics at the start of an inner loop
- **Added the `onInnerLoopEnd` hook** — invoked at the end of an inner loop, useful for post-processing
- **Renamed the `"run"` event to `"inner-loop-start"`** — aligned with hook naming, clearer semantics
- **Renamed the `"run-end"` event to `"inner-loop-end"`** — aligned with hook naming, clearer semantics

### 🛠 Optimized

- In `Agent.ts`, the variable `matchTools` was renamed to `matchedTool` for cleaner naming
- Added inner-loop comments, improving code readability

### Migration Guide

If you use any of the following APIs, update accordingly:

| Old name | New name |
|----------|----------|
| `onBeforeSend` | `onInnerLoopStart` |
| `events.on("run", ...)` | `events.on("inner-loop-start", ...)` |
| `events.on("run-end", ...)` | `events.on("inner-loop-end", ...)` |
