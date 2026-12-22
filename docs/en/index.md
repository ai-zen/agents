# AI-Zen Agents Documentation

A self-hosted agent host. It runs on your machine; sessions, workspaces, messages, attachments, the model catalog, settings and credentials all live under a data root you choose. Terminal and desktop clients connect to read and write them, and a client disconnecting, restarting or being replaced never takes the history with it.

## Three things

| Thing | What it is | Where |
|---|---|---|
| Agent host | A background process `agents-host`: holds the database and the settings, opens one WebSocket | `packages/host` in this repo, package `@ai-zen/agents-host` |
| SDK | The library for assembling a host: domain services, plugins, the wire | `packages/sdk` in this repo, package `@ai-zen/agents-sdk` |
| Client | A terminal interface and a pure stdio path, connecting to the host | another repo, [`ai-zen/cli`](https://github.com/ai-zen/cli) (package `@ai-zen/cli`) |

The kernel `@ai-zen/agents-core` owns one agent's loop: the queue, requests, tool calls, the event stream. It knows no files, no storage, no permissions and no configuration, and it knows no vendor's model protocol either — protocol adapters live in the SDK's model layer. The SDK turns the kernel into a usable set of capabilities; the host assembles the SDK into one process. The relay `@ai-zen/agents-relay` (`agents-relay`) lets remote clients come back in through a machine that can dial out.

## Documentation map

| Page | Contents |
|---|---|
| [Getting started](getting-started.md) | Start a host, the data root, connecting to it, one model, the first message; embedding it without the host |
| [Host](host.md) | Every subcommand and option of `agents-host`, the background app, the data root and `host.json`, credentials, upgrades, the relay |
| [Sessions](sessions.md) | Workspaces and sessions, three-level model resolution, thinking levels, context and memory, the two thresholds, handoff, live streams, peer sessions |
| [Capabilities](capabilities.md) | Built-in tools, skills, MCP and user tools and where they live; three permission dimensions; refresh; tool swaps; forms |
| [Settings](settings.md) | The two JSONC layers and every cell, the model catalog and endpoints, three-level resolution, credentials |
| [Plugins](plugins.md) | What a plugin is on `App`, the built-in list, plugins on disk, a minimal example |
| [SDK](sdk.md) | Embedding the SDK in your own program: assembly, plugins, the client, the exported surface, the shape of the wire |
| [ACP](acp.md) | The pipe between `agents-host acp` and an editor |

## What this repository looks like

| Package | Layer |
|---|---|
| `@ai-zen/agents-core` | The kernel: one agent's loop and events |
| `@ai-zen/agents-sdk` | Business logic: the shell (`App`) and the plugins (sessions, workspaces, definitions, models, config, settings, assets, notices, forms, search, credentials — every domain is a plugin, preinstalled by default), the wire |
| `@ai-zen/agents-host` | The product: the `agents-host` command line, the plugin list, ports and lifetime |
| `@ai-zen/agents-relay` | The relay that joins remote clients to a host; plain `ws://` only to loopback |

The repository also carries `dev-docs/` (`TRD.md`, `PRD.md`, `LEDGER.md`, `DEVELOPING.md`), which is the internal ledger, not user documentation. This `docs/` set is written for users and describes only visible behaviour.
