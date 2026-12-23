# AI-Zen Agents Documentation

AI-Zen Agents is a self-hosted agent host. The host runs on your machine and keeps sessions, workspaces, messages, attachments, the model catalog, settings and credentials under a data root you choose. Terminal and desktop clients connect to the host to read and write; disconnecting, restarting or replacing a client never loses history.

## Where to start

| You want to | Read |
|---|---|
| Start a host on this machine and have a first conversation | [Getting started](getting-started.md) |
| Deploy, stop or upgrade a host, or expose it remotely | [Host](host/index.md) |
| Manage sessions, models, memory and automatic handoff | [Sessions](sessions/index.md) |
| Add tools, skills or MCP servers, or restrict what an agent may use | [Capabilities](capabilities/index.md) |
| Change preferences, agent definitions or the model catalog | [Settings](settings/index.md) |
| Write a plugin, embed the SDK or connect an editor | [Extending](plugins/index.md) |

## Components

| Component | Description | Location |
|---|---|---|
| Agent host | The background process `agents-host`: holds the database and settings and serves one WebSocket | `packages/host` in this repository, package `@ai-zen/agents-host` |
| SDK | The library for assembling a host: domain services, plugins and the connection interfaces | `packages/sdk` in this repository, package `@ai-zen/agents-sdk` |
| Client | An interactive terminal interface and a pure stdio mode, connecting to the host | Another repository, [`ai-zen/cli`](https://github.com/ai-zen/cli) (package `@ai-zen/cli`) |

The kernel `@ai-zen/agents-core` owns one agent's loop: the queue, requests, tool calls and the event stream. It knows nothing about files, storage, permissions or configuration, and nothing about any vendor's model protocol — protocol adapters live in the SDK's model layer. The SDK turns the kernel into a set of usable capabilities; the host assembles the SDK into one process. The relay `@ai-zen/agents-relay` (`agents-relay`) lets remote clients reach a host through a machine that can dial out.

## Repository layout

| Package | Responsibility |
|---|---|
| `@ai-zen/agents-core` | Kernel: one agent's loop and events |
| `@ai-zen/agents-sdk` | Business layer: the base framework (`App`) and the plugins (sessions, workspaces, definitions, models, config, settings, assets, notices, forms, search and credentials are all provided as plugins and preinstalled by default), plus the connection interfaces |
| `@ai-zen/agents-host` | Product layer: the `agents-host` command line, the plugin list, listening ports and process lifetime |
| `@ai-zen/agents-relay` | Relay: joins remote clients to a host; plain `ws://` only to loopback |

The repository also carries `dev-docs/` (`TRD.md`, `PRD.md`, `LEDGER.md`, `DEVELOPING.md`), which is an internal record rather than user documentation. This `docs/` set is written for users and describes visible behaviour only.
