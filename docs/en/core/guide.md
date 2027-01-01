---
title: agents-core guide
description: "Using @ai-zen/agents-core directly: the minimal agent, who provides the model and the tools, and how the one-shot and resident lifetimes differ"
locale: en
---

# agents-core guide

This page explains when to use `@ai-zen/agents-core` directly, how to run an agent in a few lines of code, who provides the model and the tools, and how the one-shot and resident lifetimes differ. For the complete list of interfaces, fields and error codes see the [agents-core API reference](./reference.md).

## When this package fits

The kernel is one agent loop: it takes deliveries from a queue, hands every request to a `Model` adapter, runs the tools the model asks for, and reports every step as an event. It does not read or write files, does not persist anything, reads no configuration, and carries no user-facing text.

| You need | Use |
|---|---|
| One conversation in a script or a test, with your own model implementation | This package |
| Session persistence, workspaces, the model catalog, tool discovery, permissions | [`@ai-zen/agents-sdk`](../sdk/guide.md) |
| A background host, several clients, editor ACP | [`@ai-zen/agents-host`](../host/guide/index.md) |

## Install and run a minimal agent

```bash
npm i @ai-zen/agents-core
```

The package is ESM only. The one thing the caller has to provide is a `Model` adapter: an `id`, a `declaration`, and the implementation that turns a request into a stream of deltas. The adapter below makes no network request:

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

## Model adapters

Core carries no vendor protocol adapter. Ready-made adapters live in [agents-sdk](../sdk/guide.md) (Chat Completions, Responses, Anthropic Messages, DeepSeek, Zhipu, opencode-go); for another dialect, implement the four protected methods of `Model` (see the next section).

## Who provides the model and the tools

- **Model**: implement the four protected methods of `Model`. `formatBody` turns the request into a body, `post` sends it and returns the raw stream, `formatStream` turns that stream into `AgentNS.Delta` increments, and `formatError` turns an exception into an `AgentError`. The `declaration` states the input kinds (`text` / `image` / `file`), whether tools are supported, and optionally the context window and the thinking levels; the kernel passes messages through and does not read the declaration — it is for the caller (for example the SDK's tool and model capability checks).
- **Tools**: put objects that implement `name`, `description`, `parameters` and `call` into the `tools` array; `CallbackTool` implements the same interface with a callback. Whether a tool is available (such as its required domain, model input capabilities and image model condition) is decided by the SDK assembly through `Candidate` metadata (see [agents-sdk](../sdk/guide.md)); the core `Tool` interface carries none of these fields and the kernel only looks a tool up by name when the model asks for it and runs the requested tools concurrently.
- **Messages**: pass `messages` at construction as the beginning of the history. From then on the message array is the whole state, and at the start of the next batch a repair step corrects half-written messages and unpaired tool results.
- **Assets**: a message's `content` has only two section kinds, `text` and `asset` (`{ type: "asset", asset_id }`, optionally with `mime_type`, `width`, `height`, `label`); the caller keeps the bytes itself, and the kernel hands the sections to the model adapter as they are, which turns them into the image or file blocks of its own protocol.
  ```ts
  const agent = new Agent({ model, messages: [Message.System("Describe the image.")], lifetime: "one-shot" });
  const messages = await agent.runOnce([
    { type: "text", text: "What is in this image?" },
    { type: "asset", asset_id: "asset-1", mime_type: "image/png" },
  ]);
  ```
- **Request parameters**: `params` supplies `max_output_tokens`, `reasoning_level`, `temperature` and `stop`, which are passed to the model adapter as they are on every request.

## One-shot and resident lifetimes

The two lifetimes describe a difference in capability rather than in duration:

| Capability | `lifetime: "one-shot"` | `lifetime: "resident"` (default) |
|---|---|---|
| Waiting for a round to end | `runOnce()` and `sendAndWait()` available | Only `send()` and events |
| Later tool results | No channel to receive them; the agent is closed when `runOnce()` returns | The inner loop continues while the model requests tools |
| `restore()` | Not available | Available |

`runOnce()` starts, delivers, closes and returns the messages, and works only on a one-shot instance that has not been started yet. `restore()` also puts stored entries back into the queue unchanged, for the resident case of restoring a history. The state (`working` / `pending` / `idle`) and the input and output gates are independent of each other; `start()`, `stop()`, `kill()`, `abort()`, `pauseInboxInput()` and `pauseInboxOutput()` only act on those fields.

## Observing and intervening

`on(event, handler)` observes: every step of the loop is an event, events are facts and cannot be prevented, and a handler that throws does not affect the loop. `use(hooks)` takes part in decisions: only `onInnerLoopStart`, `onToolStart` and `onUnknownTool` may refuse a step, and they are fail-closed — a hook that throws counts as a refusal. The names of events and hooks are listed in the [agents-core API reference](./reference.md).

## How this package divides work with the SDK

Everything beyond the kernel belongs to the layer above: persistence, sessions, configuration files and capability discovery are assembled by the SDK; retries, backoff and key-error hints belong to a wrapper around the agent; idle reclamation and timers belong to the caller's own registry. When you need those capabilities, use [agents-sdk](../sdk/guide.md); when you need a background host and several clients, use [`agents-host`](../host/guide/index.md).
