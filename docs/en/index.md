# AI-Zen Agents Documentation

AI-Zen Agents is a self-hosted agent host. The host runs on your machine and keeps sessions, workspaces, messages, attachments, the model catalog, settings and credentials under a data root you choose. Terminal and desktop clients connect to the host to read and write; disconnecting, restarting or replacing a client never loses history.

The documentation is **organised by package**; each package has a Guide (how to use it, by task) and an API reference (interfaces, fields, defaults and error codes). If this is your first time, start with [Getting started](getting-started.md).

## Packages

| Package | Responsibility | Guide | API reference |
|---|---|---|---|
| `@ai-zen/agents-core` | Kernel: run a single agent inside your own program | [agents-core guide](core/guide.md) | [agents-core API reference](core/reference.md) |
| `@ai-zen/agents-sdk` | Host-side capabilities: sessions, workspaces, models, capabilities, plugins, connection interfaces | [agents-sdk guide](sdk/guide.md) | [agents-sdk API reference](sdk/reference.md) |
| `@ai-zen/agents-host` | Command line and product assembly: the background app, the data root, several clients | [agents-host guide](host/guide/index.md) | [agents-host API reference](host/reference.md) |
| `@ai-zen/agents-relay` | Relay: remote clients reach a host through a machine that can dial out | [agents-relay guide](relay/guide.md) | [agents-relay API reference](relay/reference.md) |

The client (interactive terminal interface and stdio mode) lives in another repository, [`ai-zen/cli`](https://github.com/ai-zen/cli).

## Where to start

| You want to | Read |
|---|---|
| Start a host on this machine and have a first conversation | [Getting started](getting-started.md) |
| Deploy, stop or upgrade the host, or set up tokens or the relay | [agents-host guide: running the host](host/guide/index.md) |
| Manage sessions, models, memory and automatic handoff | [agents-host guide: sessions](host/guide/sessions.md) |
| Add tools, skills or MCP servers, or restrict what an agent may use | [agents-host guide: capabilities](host/guide/capabilities.md) |
| Change settings, agent definitions or the model catalog | [agents-host guide: settings](host/guide/settings.md) |
| Connect the host to an editor that supports ACP | [agents-host guide: editor integration](host/guide/acp.md) |
| Run a single agent inside your own program | [agents-core guide](core/guide.md) |
| Embed a host, write a plugin or connect to a host | [agents-sdk guide](sdk/guide.md) |
| Look up the interface of a built-in plugin | [agents-sdk plugin reference](sdk/plugins/index.md) |
| Deploy the relay | [agents-relay guide](relay/guide.md) |

## Repository layout

| Package | Directory |
|---|---|
| `@ai-zen/agents-core` | `packages/core` |
| `@ai-zen/agents-sdk` | `packages/sdk` |
| `@ai-zen/agents-host` | `packages/host` |
| `@ai-zen/agents-relay` | `packages/relay` |

The repository also carries `dev-docs/` (`TRD.md`, `PRD.md`, `LEDGER.md`, `DEVELOPING.md`), which is an internal record rather than user documentation. This `docs/` set is written for users and describes visible behaviour only.
