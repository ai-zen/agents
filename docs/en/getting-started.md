# Getting started

## Start a host

The host is a command-line artifact; there is nothing to install globally, `npx` starts it:

```console
$ npx -y @ai-zen/agents-host@alpha serve --port 8790
serving at ws://127.0.0.1:8790 (pid 41822, data root /home/you/.ai-zen)
logs: /home/you/.ai-zen/v2/logs/app.log
```

`serve` does one thing: **it makes sure the app of this data root is running**, then exits with code 0. The background process it starts (the internal subcommand `agents-host app`) does the actual work; its log goes to the `app.log` printed on the second line. Running `serve` again is safe: it finds the app already there and prints `already serving at ws://… : nothing to do` before exiting 0.

Stop it with `agents-host stop`. Ports, listen addresses and the relay live in [Host](host.md).

## The data root

The data root is decided in this order:

| Source | Example |
|---|---|
| `--ai-zen-dir <path>` | `agents-host serve --ai-zen-dir /tmp/demo` |
| environment variable `AI_ZEN_DIR` | `AI_ZEN_DIR=/tmp/demo agents-host serve` |
| default | `~/.ai-zen` |

Everything this generation writes sits under `<data root>/v2/`:

| Path | What it is |
|---|---|
| `ai-zen.db` | The SQLite database: workspaces, sessions, messages, assets, notices, credentials, the model catalog |
| `settings.json` | User-level settings (JSONC) |
| `mcp.json` | User-level MCP server configuration |
| `agents/<id>.json` | Agent definitions; the file name is the id |
| `skills/`, `tools/` | User-level skills and user tools |
| `plugins/`, `plugins.json` | User plugin directories and their enabled state |
| `assets/` | Asset bytes, one file per content digest |
| `memory/memory.md` | Memory shared across sessions |
| `logs/app.log` | The background app's log |
| `run/` | `host.json`, `token`, `app.lock`, `next-version.json`, the two relay files |

First start writes two factory files: the default agent definition `agents/default.json` and the user-level `mcp.json` (`socket-pty` and `chrome-devtools`). The factory model catalog is always merged in from code; the database only holds the rows you changed or added. One data root holds one app at a time, guarded by `run/app.lock`. Details in [Host](host.md).

## Connect to it

The terminal client lives in another repository; install it and point it at the address:

```console
$ npm i -g @ai-zen/cli
$ ai --server ws://127.0.0.1:8790
```

Without `--server` the client opens its connect screen: choose "Local" to make sure the host on this machine is running, or "Remote" to type an address and a token. No token to copy for a local host — when a loopback instance comes up it writes a credential to `<data root>/v2/run/token` (mode `0600`) and the client reads it. For another device, mint one with `agents-host token create --note <name>`: the plaintext is printed once, the store keeps only its SHA-256.

## Configure one model

The model catalog is made of **rows in the database**, not text in a settings file. All four factory endpoints are there; what is missing is the key:

| Endpoint id | Name | baseUrl |
|---|---|---|
| `openai` | OpenAI | `https://api.openai.com/v1` |
| `bigmodelcn` | BigModelCN (Zhipu AI) | `https://open.bigmodel.cn/api/paas/v4` |
| `deepseek` | DeepSeek | `https://api.deepseek.com/v1` |
| `opencode-go` | OpenCode Go | `https://opencode.ai/inference/go/v1` |

Fill in the `apiKey` of the endpoint you want to use through `models.endpoints.update` (the `/key` screen in the terminal client), or from any client connected to the host. The four factory endpoints and the models under them come from code: an endpoint takes a key but cannot be deleted, and a model on a factory endpoint can be neither changed nor removed. To add a model of your own, create an endpoint of your own with `models.endpoints.create` first. When a key is filled in and no `defaultModel` is set yet, the host sets the model marked `primary` on that endpoint as `defaultModel`.

So that new sessions work without naming a model, set `defaultModel` to a model that exists (`settings.set`, value must be an id from the catalog). A session's model is resolved in three levels: **session > agent definition `modelId` > `defaultModel` in `settings.json`**; with none of the three it fails with `model-missing` instead of quietly picking a factory model. Details in [Settings](settings.md) and [Sessions](sessions.md).

## Say the first thing

Type in the interactive interface. You can also do without it and push one message into a session from the command line:

```console
$ npx -y @ai-zen/agents-host@alpha send --session <id or name> -- "sort this error log"
{"sessionId":"...","messageId":"..."}
```

`--session` takes a session id or a name (when exactly one session has it); `--priority` defaults to `high`; `--source` labels where the message came from; `--idempotency-key` makes a repeat with the same key and the same body add no second message. If no agent is running that session right now, the command refuses and says to wake it first. `send` itself makes sure the app of this data root is up (started with `--port 0`, so the system picks the port).

## It works without a terminal too

The host is not mandatory. `@ai-zen/agents-sdk` is a library: an `App` plus a handful of plugins is a working root — the same domain services, no background process, no port open:

```ts
import {
  App,
  BuiltinToolsPlugin,
  ConfigPlugin,
  CredentialsPlugin,
  DefinitionsPlugin,
  FileBlobsPlugin,
  SettingsPlugin,
  SkillsPlugin,
  SqliteStorePlugin,
  TrpcPlugin,
  pathsFor,
} from "@ai-zen/agents-sdk";

const app = new App({ paths: pathsFor("./demo-data") });

app.use(new SqliteStorePlugin());   // storage: MemoryStorePlugin is the in-memory one
app.use(new FileBlobsPlugin());     // bytes: MemoryBlobsPlugin is the in-memory one
app.use(new SettingsPlugin());      // the settings registry
app.use(new ConfigPlugin());        // the model catalog
app.use(new DefinitionsPlugin());   // agent definitions
app.use(new CredentialsPlugin());   // access tokens (the token gate and run/token rest on it)
app.use(new BuiltinToolsPlugin());
app.use(new SkillsPlugin());
app.use(new TrpcPlugin({ host: "127.0.0.1", port: 8790 }));

await app.start();                  // installs plugins in requires order; install both wires up and starts
const { token } = app.credentials.create("demo");
console.log(token);
```

`app.use` only registers; `app.start()` installs. `TrpcPlugin` opens the WebSocket, writes `run/host.json` and (on loopback) mints `run/token`; without it there is no door to the outside. `pathsFor` lays out the `<data root>/v2/` layout. The whole exported surface is in [SDK](sdk.md).

## From source

```bash
pnpm install
pnpm -r --filter '@ai-zen/agents-host...' build
node packages/host/dist/cli.js serve --ai-zen-dir /tmp/ai-zen-demo --port 0
```

`--port 0` lets the system pick a free port; the one it picked is the `url` in `<data root>/v2/run/host.json`. The repository root also has `pnpm dev`, which runs the build above and then `serve`.

## Next

- Every host command and what the data root looks like: [Host](host.md)
- How a session comes up, how a model is resolved, how handoff happens: [Sessions](sessions.md)
- Add your own tools, skills and MCP servers: [Capabilities](capabilities.md)
