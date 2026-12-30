---
title: Getting started
description: "Start the host, connect to it, add a model key and have your first conversation"
locale: en
---

# Getting started

This page is the shortest route on the host side: start the host, connect to it, add a model key and send one message. If you only use the terminal client you can skip the `serve` command below — when you pick Local on the connect screen, `ai` downloads the host and starts it in the background for you. When you are done, continue from the navigation on the [documentation home](index.md).

## Start the host

When you want to deploy the host yourself (for remote clients, or one host machine shared by several clients), the host ships as a command-line program, so no global install is needed first:

```console
$ npx -y @ai-zen/agents-host@alpha serve --port 8790
serving at ws://127.0.0.1:8790 (pid 41822, data root /home/you/.ai-zen)
logs: /home/you/.ai-zen/v2/logs/app.log
```

`serve` makes sure the background app of this data root is running and then exits with code 0; the process that actually serves is that background process, and its log goes to the `logs/app.log` shown above. Running the command again is safe: when the app is already running it prints `already serving at ws://127.0.0.1:8790 (pid 41822, data root: /home/you/.ai-zen): nothing to do`. Stop the host with `agents-host stop`.

The data root is taken from `--ai-zen-dir <path>`, then the environment variable `AI_ZEN_DIR`, then `~/.ai-zen`. Everything this version writes lives under `<data root>/v2/` (`ai-zen.db`, `settings.json`, `agents/`, `memory/memory.md`, `run/` and so on); for the complete layout see the [agents-host reference](host/reference.md).

## Connect to the host

The terminal client lives in another repository. Install it and point it at the address:

```console
$ npm i -g @ai-zen/cli@alpha
$ ai --server ws://127.0.0.1:8790
```

Without an address, the client opens a connection screen first: "local" makes sure a host runs on this machine and reads the local token, while "remote" asks for an address and a token. A local token is generated only while the host listens on `127.0.0.1`, and it is kept in `<data root>/v2/run/token` (mode `0600`). Tokens for other devices are created with `agents-host token create --note <name>`, and the plaintext is shown once only. For details see [Running the host](host/guide/index.md).

To connect from your own program, use the SDK client entry:

```ts
import { pathsFor, resolveDataRoot } from "@ai-zen/agents-sdk";
import { connectHost, localToken } from "@ai-zen/agents-sdk/server-client";

const paths = pathsFor(resolveDataRoot());
const { client, socket } = await connectHost("ws://127.0.0.1:8790", {
  token: localToken(paths.tokenFile),
});
console.log((await client.host.initialize.query()).versions.host);
```

`client` is a tRPC client whose procedures are nested by path segment (for example `client.session.list.query({})`). Connecting, subscribing and reading errors are covered in the [agents-sdk guide](sdk/guide.md).

## Add a model key

The model catalog lives in `<data root>/v2/models.json` (JSONC, comments allowed), not in the settings files. The factory endpoints already carry an address and their models, so only the key is missing: OpenAI (`openai`), Anthropic (`anthropic`), Google Gemini (`google`, via its OpenAI-compatible API), Zhipu (`bigmodelcn`), DeepSeek (`deepseek`), Moonshot Kimi (`moonshot`), Alibaba Cloud DashScope Qwen (`dashscope`), MiniMax (`minimax`), xAI (`xai`), OpenRouter (`openrouter`) and OpenCode Go (`opencode-go`). You can set `api_key` with `/key` in the terminal client, or from any connected client with `models.endpoints.update` and the argument `{ endpoint_id, change: { api_key } }`.

When a key is set and `default_model` is still unset, the host makes the model marked `primary` on that endpoint the `default_model`. To choose a different model, write `default_model` with `settings.set`; the value must be an id from the catalog.

A session resolves its model in three levels — session, then agent definition, then `default_model` — and returns `model-missing` when none of the three resolves, rather than silently picking another model. Endpoints, models and their defaults are described in [Settings, agent definitions and the model catalog](host/guide/settings.md).

## Send a first message

In the terminal client, type the message and send it. When you send through the SDK (using the `client` and `socket` from above), wake the session first: delivery is refused while no agent is running.

```ts
const { workspace } = await client.workspace.ensure.mutate({ cwd: process.cwd() });
const { session } = await client.session.create.mutate({ workspace_id: workspace.id });
await client.session.wake.mutate({ session_id: session.id });
await client.session.push.mutate({ session_id: session.id, content: "Group this error log by cause" });
await socket.close();
```

You can also deliver one message without opening any interface:

```console
$ npx -y @ai-zen/agents-host@alpha send --session <id-or-name> -- "Group this error log by cause"
{"session_id":"...","message_id":"..."}
```

`send` starts the app of this data root when needed, `--priority` defaults to `high`, and `--session` accepts a session id or a name that matches exactly one session. Session operations and handoff are covered in [Sessions](host/guide/sessions.md); the full list of command options is in the [agents-host reference](host/reference.md).

## Where to go next

| You want to | Read |
|---|---|
| Deploy, stop or upgrade the host, or expose it to other devices | [Running the host](host/guide/index.md) |
| Manage sessions, models, memory and automatic handoff | [Sessions](host/guide/sessions.md) |
| Add tools, skills or MCP servers, or restrict what an agent may use | [Capabilities and permissions](host/guide/capabilities.md) |
| Change settings, agent definitions or the model catalog | [Settings, agent definitions and the model catalog](host/guide/settings.md) |
| Connect the host to an editor that supports ACP | [Editor integration (ACP)](host/guide/acp.md) |
| Run a single agent inside your own program | [agents-core guide](core/guide.md) |
| Embed a host, write a plugin or connect to a host | [agents-sdk guide](sdk/guide.md) |
| Let remote clients reach the host through a relay | [agents-relay guide](relay/guide.md) |
