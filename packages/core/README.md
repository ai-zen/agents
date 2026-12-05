# @ai-zen/agents-core

The kernel of AI-Zen Agents: one `Agent` that takes deliveries from an input queue, sends each request through a `Model` adapter, runs the tools the model asks for, and reports every step as an event. It has no files, no storage, no permissions, no configuration and no user-facing copy, and it does not know which vendor answers.

[![npm](https://img.shields.io/npm/v/@ai-zen/agents-core.svg)](https://www.npmjs.com/package/@ai-zen/agents-core) ![ESM only](https://img.shields.io/badge/module-ESM-blue.svg) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ai-zen/agents/blob/main/LICENSE)

## Install

```bash
npm i @ai-zen/agents-core
```

The package is ESM only. No `node:` module is imported from `src`, so the kernel runs wherever a JavaScript engine and a `Model` exist.

## The smallest agent

A `Model` adapter is the only thing the caller has to supply: `id`, `declaration`, and a request that turns into a stream of neutral events. This one answers without a network call.

```ts
import { Agent, AgentError, AgentNS, Message, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration, ModelEvent } from "@ai-zen/agents-core";

class PingModel extends Model {
  readonly id = "ping";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: false };
  protected formatBody(request: ChatRequest) { return request; }
  protected async post(): Promise<AsyncIterable<unknown>> { return (async function* () {})(); }
  protected async *formatStream(): AsyncIterable<ModelEvent> {
    yield { kind: "text", text: "pong" };
    yield { kind: "finish", reason: AgentNS.FinishReason.Stop };
  }
  protected formatError(error: unknown) { return new AgentError("request-failed", String(error)); }
}

const agent = new Agent({
  model: new PingModel(),
  messages: [Message.System("Answer in one word.")],
  lifetime: "one-shot",
});

const messages = await agent.runOnce("ping");
console.log(messages.at(-1)?.content);
```

```console
$ node ping.mjs
pong
```

`runOnce()` takes one delivery, waits until the batch is done, closes the agent and returns the messages. It exists only on an agent whose `lifetime` is `"one-shot"`, and that lifetime is a capability difference, not a duration: a one-shot agent has no receiver left when a tool result arrives later, so it cannot host one.

A resident agent is the same object without `lifetime`: `start()` waits for deliveries, `send()` puts one in the queue at any time, `stop()` drains and ends it, and the `idle` event reports that a batch finished. Assembly from files and the resident runtime belong to [`@ai-zen/agents-sdk`](https://github.com/ai-zen/agents/blob/main/packages/sdk/README.md).

## The shape

The queue is both the inbox and the wake-up signal: while it is empty, the loop waits on its own notification, and nothing else is signalled.

```text
start() → outer loop
  for await (batch of inbox.asTakeAll())
      state = working
      repair history            ← the only place that looks back at the messages
      land the batch            ← one user message per entry with content
      emit inbox-taken
      inner loop                ← repeats while the response asked for tools
      queue empty → state = idle
```

Nothing is taken between batches. An entry that arrives while a batch runs waits for the boundary, except at priority `"high"`, which is taken between tool executions of the current batch.

Three separate answers, so that "paused" never has to mean five things:

| Place | Member | Says |
|---|---|---|
| Outward state | `agent.state` | `working` (a batch is in hand), `queued` (nothing running, entries waiting), `idle` (nothing left) |
| Input switch | `isInboxInputPaused` | `true` means `send()` is refused |
| Output switch | `isInboxOutputPaused` | `true` means nothing is taken from the next batch on |

The actions that act on those three, and on nothing else: `start()`, `stop()` (drain, then die), `kill()` (die now, discard the queue), `pauseInboxInput()` / `resumeInboxInput()`, `pauseInboxOutput()` / `resumeInboxOutput()`, and `abort()`, which cuts the in-flight request and tools and turns the output switch on.

## Events and hooks

Events are facts and cannot be stopped: `inbox-added`, `inbox-taken`, `message-added`, `message-changed`, `delta`, `tool-start`, `tool-end`, `request-ready`, `response-finished`, `idle`, `denied`, `failed`. Each carries `agent`, a monotonic `seq` and `at`. A subscriber is a bypass: a handler that throws is caught, reported as `observer-failed`, and does not disturb the loop.

Hooks are positions in the loop, mounted with `use(plugin)`. Four may refuse and fail closed: `onInnerLoopStart`, `onToolStart`, `onUnknownTool`, `onSubAgentStart`. The rest cannot refuse, and a hook that throws opens rather than closes. A refusal emits `denied` and that iteration of the loop does not run; a failure emits `failed` and leaves a half message with `status: "error"`.

## Why use it

- The messages array is the whole state: no shadow copy, no snapshot, no diff. A caller that renders or stores messages already has everything, and a repair at the head of the next batch fixes a half-written message or an unpaired tool result. [Engine](https://github.com/ai-zen/agents/blob/main/dev-docs/trd/engine.md)
- An interruption is data, not a rollback: `abortedMessageStrategy` decides whether a partial answer stays (`keep`) or is deleted (`drop`), and `abortedToolRoundStrategy` decides whether an interrupted tool round is filled or removed. Both are constructor options. [Engine](https://github.com/ai-zen/agents/blob/main/dev-docs/trd/engine.md)
- Errors stay attached to what failed: `AgentError` carries one of four codes (`request-failed`, `stream-failed`, `closed`, `input_paused`), and the same instance is the `failed` payload and the message's `error`, so it can be rebuilt from storage with `AgentError.fromJSON()`. [AgentError](https://github.com/ai-zen/agents/blob/main/packages/core/src/AgentError.ts)
- Observation and intervention are separate: `on()` reports, `use()` decides, and only the four gates above can veto. Merging them would make every subscriber a potential veto. [Engine](https://github.com/ai-zen/agents/blob/main/dev-docs/trd/engine.md)
- The export list is small and the two blurs are absent: there is no `errored` state (an error is a fact on a message) and no `aborted` flag (whether anything was cut is read from the message `status`). [Exports](https://github.com/ai-zen/agents/blob/main/packages/core/src/index.ts)

## What it does not do

| Not here | Alternative |
|---|---|
| A model adapter. Concrete dialects (OpenAI chat and Responses, DeepSeek, Zhipu, Anthropic Messages, opencode-go) are in the SDK's `MODEL_FAMILIES`; implement `Model` or use that registry | [`@ai-zen/agents-sdk`](https://github.com/ai-zen/agents/blob/main/packages/sdk/README.md) |
| Retrying, backoff, classifying an error as retryable, turning a 401 into "wrong key" | A wrapper above the agent; the kernel reports the failure and waits for the next entry |
| Persistence, sessions, configuration files, capability discovery | [`@ai-zen/agents-sdk`](https://github.com/ai-zen/agents/blob/main/packages/sdk/README.md) for assembly, the host for rows |
| Translations or user-facing copy. Engine text is English | The layer that renders for a person |
| Idle collection, reference counting, timers. The agent lives until `stop()` or `kill()` ends it | The caller's registry |

## Entry points

| Member | What it does |
|---|---|
| `send(input?)` | Puts one entry in the queue and returns; throws `closed` on a closed agent; no input turns the key only |
| `sendAndWait(input?, { signal })` | Starts if needed, sends, waits until idle, returns the messages; one-shot only |
| `runOnce(input?, { signal })` | Starts, sends, closes, waits until dead, returns the messages; one-shot only, never on a started agent |
| `restore(entries)` | Puts stored entries back unchanged: same `createdAt`, no defaults, no `inbox-added`. Refuses a one-shot agent, a closed one, or an incomplete entry |
| `clearInbox()` | Voids the queue and returns the entries it dropped |
| `inboxPending` / `inboxSize` | Reads the queue without taking anything |

## Testing

```bash
cd packages/core
npm test
```

The suite needs no network and no key: the model is handed in, so a test supplies its own. Bugs and questions belong in [the issue tracker](https://github.com/ai-zen/agents/issues).

## License

MIT
