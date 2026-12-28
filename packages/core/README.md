# @ai-zen/agents-core

The kernel of AI-Zen Agents: one `Agent` that receives deliveries from an input queue, sends each request through a `Model` adapter, runs the tools the model requests, and reports every step as an event. It has no files, no storage, no permissions, no configuration and no user-facing copy, and it carries no vendor protocol adapters beyond the small `fromOpenAI` wrapper for an OpenAI-compatible client.

[English](README.md) | [中文](README.zh.md)

[![npm](https://img.shields.io/npm/v/@ai-zen/agents-core.svg)](https://www.npmjs.com/package/@ai-zen/agents-core) ![ESM only](https://img.shields.io/badge/module-ESM-blue.svg) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ai-zen/agents/blob/main/LICENSE)

## Install

```bash
npm i @ai-zen/agents-core
```

The package is ESM only. Apart from the version lookup in `version.ts`, which reads this package's `package.json` through `node:fs`, the kernel imports no `node:` module.

## Minimal agent

A `Model` adapter is the only thing the caller has to supply: `id`, `declaration`, and an implementation that turns a request into a stream of message-shaped deltas (`AgentNS.Delta`). The adapter below produces its response without a network call.

```ts
import { Agent, AgentError, AgentNS, Message, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";

class PingModel extends Model {
  readonly id = "ping";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: false };
  protected formatBody(request: ChatRequest) { return request; }
  protected async post(): Promise<AsyncIterable<unknown>> { return (async function* () {})(); }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    yield { content: "pong" };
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

`runOnce()` takes one delivery, waits until the batch is done, closes the agent and returns the messages. It exists only on an agent whose `lifetime` is `"one-shot"`. That lifetime describes a capability difference rather than a duration: a one-shot agent has no receiver for tool results delivered later, so it cannot serve as a resident session.

A resident agent is the same object with `lifetime` omitted (the default is `"resident"`): `start()` waits for deliveries, `send()` adds an entry to the queue at any time, `stop()` drains the queue and ends it, and the `idle` event reports that a batch has finished. Assembly from files and the resident runtime belong to [`@ai-zen/agents-sdk`](https://github.com/ai-zen/agents/tree/main/packages/sdk).

## Using an OpenAI client as the model

`fromOpenAI` wraps the official `openai` client (or any client with `chat.completions.create`) into a `Model`, so no adapter class is needed:

```ts
import OpenAI from "openai";
import { Agent, Message, fromOpenAI } from "@ai-zen/agents-core";

const model = fromOpenAI(new OpenAI({ apiKey: process.env.OPENAI_API_KEY }), {
  model: "gpt-4.1-mini",
});
const agent = new Agent({
  model,
  messages: [Message.System("Answer in one word.")],
  lifetime: "one-shot",
});
console.log((await agent.runOnce("ping")).at(-1)?.content);
```

## Loop structure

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

Nothing is taken between batches. An entry that arrives while a batch is running waits for the boundary, except at priority `"high"`, which is taken between tool executions of the current batch.

State and the gates are independent, so that "paused" has only one meaning:

| Layer | Member | Meaning |
|---|---|---|
| Outward state | `agent.state` | `working` (a batch is in progress), `pending` (no batch is running, entries are waiting), `idle` (nothing is left) |
| Input gate | `isInboxInputPaused` | `true` means `send()` is refused |
| Output gate | `isInboxOutputPaused` | `true` means nothing is taken from the next batch onward |

The actions that operate on these state and gate fields, and on nothing else, are `start()`, `stop()` (drain, then end), `kill()` (end immediately and discard the queue), `pauseInboxInput()` / `resumeInboxInput()`, `pauseInboxOutput()` / `resumeInboxOutput()`, and `abort()`, which cancels the in-flight request and tools and pauses the output gate.

## Events and hooks

`on(event, handler)` observes: every step of the loop is an event, each carrying `agent`, a monotonic `seq` and `at`. Events are facts and cannot be stopped. A handler that throws is caught and reported as `observer-failed` without disturbing the loop.

`use(hooks)` participates in decisions: hooks are positions in the loop. `onInnerLoopStart`, `onToolStart` and `onUnknownTool` can refuse, and they fail closed: a hook that throws is treated as a refusal and reported as `failed`. The other hooks cannot refuse; a throw there is reported as `failed` and the step continues. A refusal emits `denied` and the refused step does not run; for a tool hook, the refusal text becomes the tool result. A failed request emits `failed` and leaves a message with `status: "error"`. The full list of events and hook names is in `dist/index.d.ts`.

## Design rationale

- The messages array is the entire state: there is no shadow copy, snapshot or diff. A repair step at the head of the next batch fixes a half-written message or an unpaired tool result.
- An interruption is data, not a rollback: `abortedStrategy` decides whether the interrupted round stays (`keep`: the answer keeps what the model had already said and a tool call without a result gets one with `status: "abort"` carrying `abortedReason`) or is deleted (`drop`). Both are constructor options. The `status` of a tool result message is its outcome (`completed` / `error` / `abort`); neither repair nor restore rewrites it, and interrupted messages still go into the next request.
- Errors stay attached to what failed: `AgentError` carries one of the codes (`request-failed`, `stream-failed`, `closed`, `input-paused`, `asset-unsupported`), and the same instance is the `failed` payload and the message's `error`, so it can be rebuilt from storage with `AgentError.fromJSON()`.
- Observation and intervention are separate: `on()` reports, `use()` decides, and only the three hooks named above can refuse.

## Scope

| Not in this package | Where it lives |
|---|---|
| A model adapter. Concrete dialects (OpenAI chat and Responses, DeepSeek, Zhipu, Anthropic Messages, opencode-go) are in the SDK's model registry | `@ai-zen/agents-sdk` |
| Retries, backoff, retry classification, and mapping a 401 to a credential message | A wrapper above the agent; the kernel reports the failure and waits for the next entry |
| Persistence, sessions, configuration files and capability discovery | `@ai-zen/agents-sdk` for assembly, the host for records |
| Translations and user-facing copy. The kernel has no translation layer | The layer that renders for a person |
| Idle collection, reference counting and timers. The agent lives until `stop()` or `kill()` ends it | The caller's registry |

## Entry points

| Member | Behavior |
|---|---|
| `send(input?)` | Adds one entry to the queue and returns; throws `closed` on a closed agent and `input-paused` when the input gate is closed; with no input, the entry carries no content and only wakes the loop |
| `sendAndWait(input?, { signal })` | Starts if needed, sends, waits until idle and returns the messages; one-shot only |
| `runOnce(input?, { signal })` | Starts, sends, closes, waits until the agent ends and returns the messages; one-shot only, and only before the agent has started |
| `restore(entries)` | Puts stored entries back unchanged: same `createdAt`, no defaults, no `inbox-added`. Refuses a one-shot agent, a closed agent or a malformed entry |
| `clearInbox()` | Clears the queue and returns the entries it removed |
| `rewind(messageId)` | Drops that message and everything after it, and returns the dropped messages |
| `inboxPending` / `inboxSize` | Reads the queue without taking anything |

The rest of the exported surface (`Model`, `Message`, `Tool`, `CallbackTool`, `ToolCallContext`, `applyChunk`, `AgentError`, the `AgentNS` namespace, `CORE_VERSION` and others) is typed in `dist/index.d.ts`. Design notes are in [`dev-docs/TRD.md`](https://github.com/ai-zen/agents/blob/main/dev-docs/TRD.md).

## Testing

```bash
cd packages/core
npm test
```

The test suite needs no network and no API key. Bug reports and questions can be filed in [the issue tracker](https://github.com/ai-zen/agents/issues).

## License

MIT, see [`LICENSE`](LICENSE).
