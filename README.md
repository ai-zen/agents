# AI-Zen Agents

English | [中文](README.zh.md)

The local agent host of AI-Zen. It runs on your machine, keeps sessions, workspaces, messages, attachments, the model catalog, settings and credentials under a data root, and serves them over WebSocket. Terminal and desktop clients live in another repository ([`ai-zen/cli`](https://github.com/ai-zen/cli)) and connect to the host to read and write that content.

## Capabilities

- **Messages during a running turn.** You can continue typing while the agent is working. The message enters the queue and is taken at the appropriate point: a `high`-priority message in the gap after the current batch of tool calls, a `low`-priority message after the current batch completes. There is no need to wait for the turn to end or to cancel it manually.
- **Background commands.** Long-running commands such as builds and tests can run in the background while the agent continues with other work; when the command finishes, its result returns to the conversation as a new message.
- **Multi-agent collaboration.** A session can create a child session for an independent task, or send a message to an existing session. With different agent definitions, you can build Router / Worker style "SuperAgent" setups.
- **Prefix-cache efficiency.** The design centres on prefix-cache hits: history that has been sent is not rewritten, and tool and MCP definitions are kept from bloating the context.
- **Tools, skills and permissions.** Agents extend through tools, SKILLs and MCP. Permissions are declared as `allow` / `deny` per dimension (tools, skills, MCPs); a tool that is not permitted never enters the model's capability list, rather than being refused after the call.
- **Progressive MCP disclosure.** MCP server tools do not enter the capability list individually. A small set of runtime tools — `load_mcp` to connect a server and read its tool list, `call_mcp_tool` to call a tool, and the resource and task tools — is used on demand, so every MCP definition is not placed in the context.
- **Context handoff.** When the context exceeds the handoff threshold, a handoff document is written while the session is idle — goal, current state, done and not done, key decisions, constraints, changed files and next steps — and the session continues in a clean context, with the old conversation kept as an archived session. The document can be audited, committed to Git, and picked up by any coding agent.
- **Interactive and stdio modes.** Hold a full conversation in an interactive client, or ask one-shot questions over stdio with the output redirected to another program.

## Getting started

The host is distributed as a command-line program and needs no prior global installation; start it with `npx`:

```console
$ npx -y @ai-zen/agents-host@alpha serve --port 8790
serving at ws://127.0.0.1:8790 (pid 41822, data root /home/you/.ai-zen)
logs: /home/you/.ai-zen/v2/logs/app.log
```

`serve` checks whether the host of this data root is already running, starts it if not, and then exits. The background process provides the service; its output goes to the log file shown on the last line. To stop it, run `agents-host stop`. The data root is determined by `--ai-zen-dir`, then the `AI_ZEN_DIR` environment variable, then `~/.ai-zen`. Other subcommands are listed by `agents-host --help`.

To use it from an editor that supports ACP, put this command into the editor's ACP configuration:

```json
{
  "command": "npx",
  "args": ["-y", "@ai-zen/agents-host@alpha", "acp"]
}
```

## Repository layout

| Package | Description |
|---|---|
| `packages/core` | Kernel: the loop and events of a single agent |
| `packages/sdk` | Business layer: the shell (`App`), plugins and the wire |
| `packages/host` | Product layer: the `agents-host` command line, plugin list, ports and lifetime |
| `packages/relay` | Relay: joins remote clients to a host; plain `ws://` only to loopback |

## Documentation

- For users: [`docs/en/index.md`](docs/en/index.md) — getting started, the host, sessions, capabilities, settings, plugins, the SDK, ACP
- For developers: [`dev-docs/LEDGER.md`](dev-docs/LEDGER.md) (documentation map), [`dev-docs/TRD.md`](dev-docs/TRD.md) (design), [`dev-docs/DEVELOPING.md`](dev-docs/DEVELOPING.md) (build and test)
- Contributing: [`AGENTS.md`](AGENTS.md)

## License

MIT, see [`LICENSE`](LICENSE).
