# Getting started

This page covers starting a host, the data root, connecting a client, configuring a model and having a first conversation. After that, continue with [Host](host/index.md), [Sessions](sessions/index.md) or [Capabilities](capabilities/index.md) as needed.

## Start a host

The host ships as a command-line program and needs no prior global install; start it with `npx`:

```console
$ npx -y @ai-zen/agents-host@alpha serve --port 8790
serving at ws://127.0.0.1:8790 (pid 41822, data root /home/you/.ai-zen)
logs: /home/you/.ai-zen/v2/logs/app.log
```

`serve` does one thing: **it makes sure the app of this data root is running**, then exits with code 0. The process that actually serves is the background process it starts (the internal subcommand `agents-host app`); its log goes to the `app.log` shown above. Running `serve` again is safe: when the app is already running it prints `already serving at ws://… : nothing to do` and exits 0.

Stop the host with `agents-host stop`. For the remaining commands and options, see [Host](host/index.md).

## The data root

The data root is decided in this order:

| Source | Example |
|---|---|
| `--ai-zen-dir <path>` | `agents-host serve --ai-zen-dir /tmp/demo` |
| Environment variable `AI_ZEN_DIR` | `AI_ZEN_DIR=/tmp/demo agents-host serve` |
| Default | `~/.ai-zen` |

Everything this version writes lives under `<data root>/v2/`. The most frequently used paths are listed below; for the full list see [Runtime environment](host/runtime.md):

| Path | Description |
|---|---|
| `ai-zen.db` | SQLite database: workspaces, sessions, messages, assets, notices, credentials, model catalog |
| `settings.json` | User-level settings (JSONC) |
| `agents/<id>.json` | Agent definitions; the file name is the id |
| `memory/memory.md` | Memory shared across sessions |
| `logs/app.log` | Log of the background app |

## Connect to the host

The terminal client lives in another repository. Install it and point it at the address:

```console
$ npm i -g @ai-zen/cli
$ ai --server ws://127.0.0.1:8790
```

Without `--server`, the client opens a connection screen first: choosing "local" makes sure a host runs on this machine, while "remote" asks for an address and a token. The local token does not need to be entered by hand: a loopback instance writes its credential to `<data root>/v2/run/token` (mode `0600`) at start-up, and the client reads that file. For other devices, create a token with `agents-host token create --note <name>`; the plaintext is printed once and only its SHA-256 digest is stored.

## Configure a model

The model catalog consists of **database entities**, not text in a settings file. The factory endpoints are already present; only the key is missing:

| Endpoint id | Name | baseUrl |
|---|---|---|
| `openai` | OpenAI | `https://api.openai.com/v1` |
| `bigmodelcn` | BigModelCN (Zhipu AI) | `https://open.bigmodel.cn/api/paas/v4` |
| `deepseek` | DeepSeek | `https://api.deepseek.com/v1` |
| `opencode-go` | OpenCode Go | `https://opencode.ai/inference/go/v1` |

Set `apiKey` on the endpoint you want to use: call `models.endpoints.update` (the `/key` screen in the terminal client), or call it from any connected client. When a key is set and no `defaultModel` exists yet, the host sets the endpoint's `primary` model as `defaultModel`.

If new sessions should run without specifying a model, set `defaultModel` to an existing model (`settings.set`; the value must be an id from the catalog). A session resolves its model in three levels: **session > agent definition `modelId` > `settings.json` `defaultModel`**; when none resolves, the host returns `model-missing` instead of silently choosing one. See [Model catalog](settings/models.md) for details.

## The first conversation

In the interactive interface, type the message directly. Without the interface, you can deliver a message to a session from the command line:

```console
$ npx -y @ai-zen/agents-host@alpha send --session <id-or-name> -- "Classify this error log"
{"sessionId":"...","messageId":"..."}
```

`--session` accepts a session id or a name (when the name is unique); `--priority` defaults to `high`, `--source` labels where the message comes from, and `--idempotency-key` makes repeated deliveries with the same key and body record only one message. If no agent is running for the target session, the command is rejected with a hint to wake the session first. `send` starts the app of this data root automatically (with `--port 0`; the port is chosen by the system).

## Using the SDK without a host

A host is not required. `@ai-zen/agents-sdk` is a library: `App` plus optional plugins form a working runtime with the same domain services, no background process and no listening port. See [Embedding the host](sdk/index.md) for an example.

## Starting from source

```bash
pnpm install
pnpm -r --filter '@ai-zen/agents-host...' build
node packages/host/dist/cli.js serve --ai-zen-dir /tmp/ai-zen-demo --port 0
```

`--port 0` lets the system pick a free port; the port actually used is written to the `url` field of `<data root>/v2/run/host.json`. The repository root also provides `pnpm dev`, which runs the build above followed by `serve`.
