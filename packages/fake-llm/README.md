# @ai-zen/fake-llm

An OpenAI-compatible fake endpoint for tests: hand it one target message — the message a provider would have sent — and it streams back the delta sequence that message would have arrived as. Content, split points and timing are all decided by the caller, so an assertion can use equality instead of "not empty". Zero runtime dependencies (`node:http` only), no network, no API key, no model.

## How it is used

This package is part of the `ai-zen/agents` workspace and has no registry release; the tests take it as a workspace dependency:

```json
"@ai-zen/fake-llm": "workspace:*"
```

```bash
pnpm build-fake-llm    # produces dist/, which is what the tests import
```

## Quick start

```ts
import { startFakeLlm } from "@ai-zen/fake-llm";

const llm = await startFakeLlm({ reply: "Hello from a fake endpoint.", chunks: 1 });

const response = await fetch(`${llm.baseUrl}/chat/completions`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    model: "fake-model",
    stream: true,
    messages: [{ role: "user", content: "hi" }],
  }),
});

console.log(await response.text());
await llm.close();
```

That prints one frame per line, with the envelope OpenAI clients expect:

```text
data: {"id":"chatcmpl-fake","object":"chat.completion.chunk","created":0,"model":"fake-model","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}

data: {"id":"chatcmpl-fake","object":"chat.completion.chunk","created":0,"model":"fake-model","choices":[{"index":0,"delta":{"content":"Hello from a fake endpoint."},"finish_reason":null}]}

data: {"id":"chatcmpl-fake","object":"chat.completion.chunk","created":0,"model":"fake-model","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":21,"completion_tokens":7,"total_tokens":28}}

data: [DONE]
```

`baseUrl` is `http://127.0.0.1:<port>/v1` with a port the system assigns. The endpoint serves `POST <baseUrl>/chat/completions` and does not inspect the path any further, so a client that appends `/v1` a second time still reaches it; `/models` is not implemented because nothing under test calls it. `close()` must be called when the endpoint is no longer needed, otherwise the process stays alive.

## One message in, a delta sequence out

The target message has the shape of an assistant message in OpenAI's API: `content` is a string or an array of content parts, plus `reasoning_content`, `tool_calls`, `usage` and `finish_reason`. [`buildDeltas`](https://github.com/ai-zen/agents/blob/main/packages/fake-llm/src/deltas.ts) reverses one such message into the frames that carry it:

| # | delta | why |
|---|---|---|
| 1 | `{ role: "assistant", content: "" }` | every stream opens with the role and empty content; the endpoint sends this frame itself |
| 2 | `{ reasoning_content: "chec" }` | reasoning is cut at `chunkSize`, or into `chunks` pieces, and sent one frame per piece |
| 3 | `{ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "read_file", arguments: "" } }] }` | the first frame of a tool call carries `index`, `id` and the function name |
| 4 | `{ tool_calls: [{ index: 0, function: { arguments: "{\"pa" } }] }` | arguments follow in increments, split verbatim |
| 5 | `{ content: "read" }` | content is cut the same way as reasoning |

Rules the table does not show:

- Order. Without `stream_order` the three groups go out one after another: reasoning, tool calls, content. `stream_order: ["reasoning", "content"]` interleaves them — the endpoint takes the next frame of the named group in turns and skips a group with nothing left. A group missing from `stream_order` is appended at the end, so content cannot disappear by accident.
- Tool calls. `function.arguments` stays a string: it is cut at `chunkSize` (or into `chunks` pieces) and never parsed, so whitespace and key order survive the round trip. A tool call without `id` gets `call_<index>`, and `index` defaults to the position in the array.
- Content parts. When `content` is an array, each part becomes one frame carrying its own `index`, which is how a client knows which part a text increment belongs to. `chunkSize` still applies inside text parts; `chunks` does not.
- `finish_reason`. Taken from the message; when it is omitted, a message with tool calls ends with `tool_calls` and everything else ends with `stop`.
- `usage`. The message's own `usage` wins, then the endpoint option `usage`, then a fixed pair of 21 and 7. It always lands on the closing frame; `stream_options.include_usage` is not required.
- Non-streaming requests (`stream` absent or false) return the whole message at once in OpenAI's `chat.completion` shape: `choices[0].message` carries the same fields, plus `finish_reason` and `usage`.

## Scripts and failure injection

`reply` decides what a given request gets back: one message for every request, a string (content only), an array picked by request number and stuck on the last entry, or a function that receives the parsed request body and the request number, counted from 0 in arrival order. The function form gets the body as it arrived, without normalization, so a test can read `messages` and branch on it.

| Option | What it does |
|---|---|
| `chunks` / `chunkSize` | How finely the message is cut (piece count / characters per piece; `chunkSize` wins) |
| `chunkDelayMs` | Gap between two frames; the window a test needs to look at a stream mid-flight |
| `jsonDelayMs` | Gap before a non-streaming reply; the window a test needs to cancel a request in flight |
| `breakAfter` | After that many frames the socket is dropped: no closing frame, no `[DONE]`. The only way to reproduce "the reply started and then the stream died" |
| `failWith` | Respond with that status and message in OpenAI's error shape |
| `failOn` | Restrict `failWith` to one request number; other requests answer normally |

What can be observed afterwards:

| Field | Meaning |
|---|---|
| `llm.baseUrl` | Root address, goes straight into an endpoint config |
| `llm.requests` | Every request received, in arrival order: `method`, `path`, parsed `body`, `headers` |
| `llm.requests[i].aborted` | The client hung up before the response was finished, which is the only outside evidence that a cancel reached the socket. Requests the endpoint itself dropped stay `false` |
| `await llm.close()` | Stop listening |

## API

```ts
import { startFakeLlm, buildDeltas, cutText, splitReply, DEFAULT_CHUNKS } from "@ai-zen/fake-llm";
```

`buildDeltas(message, chunking)` is the reversal itself: it returns the frames that follow the opening frame, with no HTTP involved. A test that asserts on split points rather than on the wire uses it directly. Options, message, request and delta types (`FakeLlmOptions`, `FakeLlmMessage`, `FakeLlmRequest`, `FakeLlmDelta`, and the rest) are exported from the same entry point.

## What it does not do

- It does not implement the API. Chat completions are the whole surface: no `/models`, no embeddings, no token counting, no authentication check. A test that needs another endpoint puts a second small server in the test, or records the provider's real responses.
- It does not generate anything. Every reply comes from `reply`, and the default answer plus the fixed 21/7 usage are placeholders; when the numbers matter, set `usage` on the message or on the endpoint.
- It does not parse or validate tool arguments. They are cut as text so that formatting survives; a test that needs the arguments to be valid JSON asserts that itself.
- It does not leave the machine. It listens on `127.0.0.1` on an assigned port, so it stands in for a provider on the same host, not for a remote service across a network.

## Documentation

- [`ai-zen/agents`](https://github.com/ai-zen/agents/blob/main/README.md) — the workspace this package belongs to
- [`@ai-zen/agents-host`](https://github.com/ai-zen/agents/blob/main/packages/host/README.md) — the service whose end-to-end tests use this endpoint
- [Issues](https://github.com/ai-zen/agents/issues) — bug reports and feature requests

## License

MIT
