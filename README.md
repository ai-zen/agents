# AI-Zen Agents

A self-hosted toolkit for LLM agents on Node.js: a kernel that runs one agent's request and tool loop, a business layer that keeps sessions, workspaces and assets as rows and builds agents from files on disk, and a host that opens the database and serves those rows to clients. No cloud service holds the history, and no layer knows which model vendor answers.

[![npm: agents-sdk](https://img.shields.io/npm/v/@ai-zen/agents-sdk.svg)](https://www.npmjs.com/package/@ai-zen/agents-sdk) [![npm: agents-core](https://img.shields.io/npm/v/@ai-zen/agents-core.svg)](https://www.npmjs.com/package/@ai-zen/agents-core) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ai-zen/agents/blob/main/LICENSE)

```bash
npm i @ai-zen/agents-core @ai-zen/agents-sdk
```

Both packages are ESM and run on Node.js 24 or newer. A call also needs one endpoint of the four in the factory configuration, with its key filled in.

## The three layers

| Package | Adds | Needs |
|---|---|---|
| [`@ai-zen/agents-core`](https://github.com/ai-zen/agents/blob/main/packages/core/README.md) | One agent: an input queue, the request and tool loop, an event stream, plugin hooks. No files, no storage, no permissions, no configuration | a `Model` object and a messages array |
| [`@ai-zen/agents-sdk`](https://github.com/ai-zen/agents/blob/main/packages/sdk/README.md) | The business layer: `App` as the only context, nine domains (workspaces, sessions, notices, forms, assets, credentials, search, definitions, config), rows in a `Store` and bytes in a `Blobs`, plus assembly from files on disk: agent definitions, three-level model resolution, four permission dimensions, tools, skills, MCP servers, sub-agents, handoff | `core` |
| `@ai-zen/agents-host` | The product: the data root, the port, the plugin list, the command line and the signals. It opens `ai-zen.db`, builds `App` and serves it over a loopback WebSocket | `sdk` |

The three edges point one way. `core` is handed a model and messages; `sdk` owns the rows and reads the files; `host` owns the process and the socket. A one-call answer needs the first two. A service needs all three.

## One call

The whole setup below is one file: configuration, one container, one agent, one answer.

```ts
import { homedir } from "node:os";
import { join } from "node:path";
import { ConfigManager, DEFAULT_AGENT_ID, Scope, allInOne, createAgent } from "@ai-zen/agents-sdk";

const base = process.env.AI_ZEN_DIR ?? join(homedir(), ".ai-zen");
const config = new ConfigManager(join(base, "config.json"));
await config.bootstrap(); // writes config.json, agents/default.json and mcp.json on first run

// The factory configuration ships empty keys and binds no model: set both.
const current = await config.read();
const endpoints = current.endpoints.map((endpoint) =>
  endpoint.id === "deepseek" ? { ...endpoint, apiKey: process.env.DEEPSEEK_API_KEY ?? "" } : endpoint,
);
await config.write({ ...current, defaultModel: "deepseek-flash", endpoints });

const scope = new Scope({ getConfig: () => config.read(), agentsDir: join(base, "agents"), cwd: process.cwd() })
  .use(...allInOne({}));
await scope.init();

const agent = await createAgent(scope, DEFAULT_AGENT_ID, { lifetime: "one-shot" });
console.log((await agent.runOnce("In one sentence, what is a tool call?")).at(-1)?.content);
```

It prints the assistant's answer as one string, for example `A tool call is the model asking the runtime to run a named function with JSON arguments.` The agent then closes itself: `runOnce()` exists only on an agent whose `lifetime` is `"one-shot"`. The built-in tools act on `process.cwd()`.

A resident agent is the same assembly minus `lifetime`: `send()` accepts a message at any time, the `idle` event says the batch is done, `stop()` ends it. [The SDK README](https://github.com/ai-zen/agents/blob/main/packages/sdk/README.md#a-resident-agent) shows that shape, and [the core README](https://github.com/ai-zen/agents/blob/main/packages/core/README.md) shows a kernel with no network at all.

## Why use it

- Vendor-neutral by construction: seven request dialects live in one registry (`openai-chat`, `openai-responses`, `deepseek-chat`, `zhipu-chat`, `anthropic-messages`, `opencode-go-chat`, `opencode-go-responses`), and the kernel sees only a neutral event stream. [Registry](https://github.com/ai-zen/agents/blob/main/packages/sdk/src/models/registry.ts)
- A denied capability never reaches the model: permissions filter the candidate names at assembly time, so the tool list the model receives does not contain it. [PermissionEvaluator](https://github.com/ai-zen/agents/blob/main/packages/sdk/src/scope/PermissionEvaluator.ts)
- The tool list stays small: skills and MCP servers contribute one entry point each (`load_skill`, `load_mcp`), so adding ten skills does not add ten tools. [Capabilities](https://github.com/ai-zen/agents/blob/main/docs/en/capabilities.md)
- A long tool output does not enter the context whole: above `maxToolOutput` (32768 characters by default) the full text is written to a file and the model gets a head and tail preview with the path. [Cost](https://github.com/ai-zen/agents/blob/main/docs/en/cost.md)
- Context pressure produces a document, not a summary: at the soft threshold the agent verifies the workspace and writes nine fixed sections to `<cwd>/.ai-zen/handoffs/<timestamp>.md`, which any agent or person can continue from. [Handoff](https://github.com/ai-zen/agents/blob/main/docs/en/handoff.md)
- A background command reports back on its own: `async_exec` and `async_timeout` return immediately, and the output arrives later as a new message that wakes the agent, so no polling with `sleep` is needed. [Agent](https://github.com/ai-zen/agents/blob/main/docs/en/agent.md)
- Tests need no key and no network: `@ai-zen/fake-llm` is an OpenAI-compatible server with no runtime dependencies that replays a scripted delta stream. [fake-llm](https://github.com/ai-zen/agents/blob/main/packages/fake-llm/README.md)

## What it does not do

- It needs an endpoint and a key. `core` ships no model adapter, the four factory endpoints have empty `apiKey` fields, and the factory configuration binds no default model, so `createAgent` refuses to build an agent until `defaultModel` or a definition's `modelId` is set. Alternative: a hosted assistant product.
- It does not target browsers or edge runtimes. `sdk` reads definitions with `node:fs`, `host` uses `node:sqlite`. Alternative: talk to a host over WebSocket from the browser through `@ai-zen/agents-client`.
- It is not a multi-tenant service. A host is one process per data root, listening on loopback with one credential file; `--public` widens the interface, not the trust model. Alternative: one host per user, or an own service in front of `@ai-zen/agents-sdk`.
- It is not a user interface. The connection library `@ai-zen/agents-client` ships here; the terminal and desktop front ends are built on it and live outside this repository.

## The host

```bash
pnpm install
pnpm -r --filter '@ai-zen/agents-host...' build
node packages/host/dist/cli.js serve
```

```console
$ node packages/host/dist/cli.js serve
Listening on ws://127.0.0.1:8790
Version: 0.2.0-alpha.11
Discovery file: /home/user/.ai-zen/run/host.json
Logs: /home/user/.ai-zen/logs
Credential file: /home/user/.ai-zen/run/token
```

The data root comes from `AI_ZEN_DIR` and defaults to `~/.ai-zen`; `--port`, `--host`, `--public` and `--ai-zen-dir` override the defaults. A local instance writes a credential for local clients, so `token create` is only needed for another machine, and its plaintext is shown once while the database keeps a digest. `token list`, `token revoke <id>` and `stop` are the other subcommands.

## Documentation

- [Getting started](https://github.com/ai-zen/agents/blob/main/docs/en/getting-started.md) and the rest of the [English documentation](https://github.com/ai-zen/agents/blob/main/docs/en/index.md)
- [TRD](https://github.com/ai-zen/agents/blob/main/dev-docs/TRD.md): what each layer must and must not do
- [TRD §11, the kernel](https://github.com/ai-zen/agents/blob/main/dev-docs/TRD.md#11-内核core): The kernel section describes what one agent is made of and what happens to it in one turn.

Bugs and errors belong in [the issue tracker](https://github.com/ai-zen/agents/issues).

## License

MIT
