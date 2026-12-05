# @ai-zen/agents-sdk

The assembly layer of AI-Zen Agents: reads `config.json` and the agent definitions on disk, resolves which model answers, filters tools, skills, MCP servers and sub-agents through four permission dimensions, and hands back an agent that stays resident. One runtime on top keeps an agent per session and lets sessions post to each other, and the package owns no storage, no connections and no user-visible text.

[![npm](https://img.shields.io/npm/v/@ai-zen/agents-sdk.svg)](https://www.npmjs.com/package/@ai-zen/agents-sdk) ![ESM only](https://img.shields.io/badge/module-ESM-blue.svg) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ai-zen/agents/blob/main/LICENSE)

## Install

```bash
npm i @ai-zen/agents-sdk
```

## A resident agent

```ts
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigManager, DEFAULT_AGENT_ID, Scope, allInOne, createAgent } from "@ai-zen/agents-sdk";

const base = await mkdtemp(join(tmpdir(), "agents-"));
const config = new ConfigManager(join(base, "config.json"));
await config.bootstrap(); // config.json, agents/default.json, mcp.json

const current = await config.read();
const endpoints = current.endpoints.map((endpoint) =>
  endpoint.id === "deepseek" ? { ...endpoint, apiKey: process.env.DEEPSEEK_API_KEY ?? "" } : endpoint,
);
await config.write({ ...current, endpoints });

const scope = new Scope({ getConfig: () => config.read(), agentsDir: join(base, "agents"), cwd: base })
  .use(...allInOne({}));
await scope.init();

const agent = await createAgent(scope, DEFAULT_AGENT_ID, { modelId: "deepseek-flash" });
const exited = agent.start();
const idle = new Promise<void>((resolve) => agent.on("idle", () => resolve()));

agent.send("Say hello in one line.");
agent.send("And one more line."); // both land in one batch, one request

await idle;
console.log(agent.messages.at(-1)?.content);

agent.stop();
await exited;
await scope.dispose();
```

It prints the assistant's answer as one string. Three things trip people up, and all three are above:

- `config.read()` returns a promise. Without the `await`, everything downstream reads an empty configuration.
- The factory configuration has four endpoints with empty `apiKey` fields and no `defaultModel`, so `createAgent` throws `Agent "default" has no model bound: no session override, no "modelId" in its definition, and no "defaultModel" in the config` until one of them is set. The `modelId` option above is the session level of the resolution; setting `defaultModel` in the configuration is the global level.
- `createAgent` builds a resident agent unless `lifetime: "one-shot"` is passed. A resident agent has no "send and wait": `send()` returns once the entry is queued, the answer arrives as messages, and `idle` is the report that the batch finished.

For one call and one answer there is `runOnce()`, which exists only on a one-shot agent; the [repository README](https://github.com/ai-zen/agents/blob/main/README.md#one-call) shows that path.

## What it assembles

`allInOne(options)` returns the five standard capability sources in this order, so a later source wins when two offer the same name: built-in tools, user tool scripts, skills, MCP servers, sub-agent definitions. A source can be replaced by constructing its plugin directly and calling `use()`. The built-in set is 22 tools.

| Step | Member |
|---|---|
| Read configuration and definitions | `ConfigManager`, `AgentRepository` (`<agentsDir>/<id>.json`) |
| Decide which model answers | `resolveModel` / `resolveModelParams`: session override > `modelId` in the definition > `config.defaultModel`; parameters come from whichever level supplied the model, never from two levels at once |
| Decide what the agent may use | `PermissionEvaluator`, four dimensions (`tools`, `skills`, `mcps`, `subagents`), each `{allow}` or `{deny}`, `*` supported. Filtering happens before instantiation, so a denied name never appears in the tool list the model receives, and a dimension with no policy denies everything |
| Build the agent | `createAgent(scope, agentId, options)`, returning `SdkAgent`: an `Agent` plus `scope` and the definition in effect, plus `useModel()` to switch model in place |

`Scope` is one container per directory: configuration, `cwd`, the definitions directory, the plugins and the tools they produced. `getConfig` is a port, so `refresh()` re-reads the configuration instead of rebuilding the container; `dispose()` tears it down. [Capabilities](https://github.com/ai-zen/agents/blob/main/docs/en/capabilities.md) covers the file layouts, [MCP](https://github.com/ai-zen/agents/blob/main/docs/en/mcp.md) covers server discovery and the five MCP tools.

## The runtime

`AgentRuntime` keeps one resident agent per session and forwards the kernel's facts outward.

| Member | What it does |
|---|---|
| `wake(sessionId, materials)` | Assemble, register, start. Idempotent, and concurrent calls share one assembly |
| `post({ from, to, content })` | Put one sentence in another session's queue at high priority; answers `{ok: true, owned}` or a reason (`gone`: no such session, `dead`: the row exists and no agent behind it) |
| `status(sessionId)` | Working or idle, alive or not, name, an excerpt of the last assistant message |
| `openPeer({ from, prompt, agentId?, modelId?, label? })` | Open a peer session, wake it, post the first prompt, return at once |
| `kill(sessionId)` / `close()` | Unregister and kill one, or kill everything and tear every container down |
| `observe(listener)` | Subscribe to the facts: `resident:appeared`, `resident:gone`, `scope:appeared`, `scope:refreshed`, `scope:gone`, and every kernel event with `sessionId` added |

`Scopes` owns the container registry: `for(cwd)` builds one per directory, `dispose(cwd)` refuses while a session is still alive there, `refreshAll()` and `disposeAll()` serve configuration reload and shutdown. There is no idle timer and no reference counting, because "nobody is using it" is not a decidable state.

The ports the runtime borrows are `openScope`, `open`, and optionally `stored` (read a session row that has no agent) and `log`; a host writes the row, chooses the identity and hands back `WakeMaterials`. The peer tools (`create_session`, `post_message`, `read_session_status`) talk to a `PeerSessionPort`, which `RuntimePeerSessions` implements, so they work without a host and do not exist when no port is given. [Live objects](https://github.com/ai-zen/agents/blob/main/dev-docs/trd/live-objects.md) has the full contract.

## Handoff

`HandoffService.handoff()` gives the agent one instruction to write the document instead of compressing the conversation; `migrate()` writes it and commits the new memory. The writer is `self` (the same agent) or `summary` (one separate call over a serialized history); the old messages are `omit`ted from later requests or `prune`d. `HandoffGuardPlugin` allows only the write to the handoff document during that batch. [Handoff](https://github.com/ai-zen/agents/blob/main/docs/en/handoff.md)

## Why use it

- A capability that was denied never reaches the model, because filtering happens on candidate names before instantiation rather than on calls after the fact. [PermissionEvaluator](https://github.com/ai-zen/agents/blob/main/packages/sdk/src/scope/PermissionEvaluator.ts)
- Model resolution has one implementation, and the request parameters follow the level that supplied the model, so a session that switches model cannot send the previous model's parameters. [resolveModel](https://github.com/ai-zen/agents/blob/main/packages/sdk/src/runtime/resolveModel.ts)
- MCP connections are lazy and belong to one manager: `load_mcp` connects, an unused stdio connection is dropped after 30 minutes (5 for http), and a configuration change reconciles by disconnecting only the removed and changed servers. [McpConnectionManager](https://github.com/ai-zen/agents/blob/main/packages/sdk/src/scope/plugins/mcp/McpConnectionManager.ts)
- A background command or timer reports back as a delivery into the same session, so a long run needs no polling; a one-shot agent is never given those tools, because no receiver exists when the result arrives. [Agent](https://github.com/ai-zen/agents/blob/main/docs/en/agent.md)
- Cost is measurable from here: the tool list stays small because skills and MCP servers contribute one entry point each, and every assistant message carries the usage of the request that produced it. [Cost](https://github.com/ai-zen/agents/blob/main/docs/en/cost.md)

## What it does not do

| Not here | Alternative |
|---|---|
| Persistence: tables, migrations, message rows, workspaces, assets | `@ai-zen/agents-host`, or an own store behind the four runtime ports |
| Connections: listening sockets, discovery files, credentials, client sessions | `@ai-zen/agents-host`; this package never imports it |
| User-visible copy, languages, `i18n`. A session is an opaque `string` here, and its name is asked from a port | The layer that renders for a person |
| A scheduler or an idle timer. A container lives while someone holds it, and an agent lives until `stop()` or `kill()` ends it | The caller's registry |

## Testing

```bash
cd packages/sdk
npm test          # no key, no network
npm run test:e2e  # cases that need a key or a real MCP server
```

The fake endpoint used by the suite lives in [`@ai-zen/fake-llm`](https://github.com/ai-zen/agents/blob/main/packages/fake-llm/README.md). Bugs and questions belong in [the issue tracker](https://github.com/ai-zen/agents/issues).

## License

MIT
