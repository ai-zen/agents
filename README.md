# AI-Zen Agents

English | [中文](README.zh.md)

The local agent host of AI-Zen. It runs on your machine, keeps sessions, projects, messages and attachments in one local database, and serves them over WebSocket. Terminal and desktop clients live in another repository ([`ai-zen/cli`](https://github.com/ai-zen/cli)) and connect here to read and write that content.

## What it can do for you

- **Speak up at any time.** You can keep typing while the agent is working: the message joins the inbox and is taken at the right moment — no need to wait for the turn to end or to cancel it by hand.
- **Background commands.** Long-running commands such as builds and tests can run in the background while the agent does something else; when the command ends, its result comes back as a new message in the conversation.
- **Multi-agent collaboration.** A session can open a child session for an independent task, or send a message to a resident session; with different agent definitions you can build Router / Worker style "SuperAgent" setups.
- **Cache friendly.** The design centres on prefix-cache hits: history that has been sent is not rewritten, and tool and MCP definitions do not bloat the context.
- **Tools, skills and permissions.** Agents extend through tools, SKILLs and MCP. Permissions are written as allow / deny per dimension (tools, skills, MCPs); a tool you are not allowed to use never appears in the model's capability list instead of being rejected after the call.
- **MCP is progressive too.** The list has one `load_mcp`: connect that server and fetch its tool list when needed, then call through `call_mcp_tool`, without putting every MCP definition into the context.
- **Automatic handoff when context fills up.** When idle and near the limit it writes a handoff document — goal, state of play, done and not done, key decisions, constraints, changed files, next steps — and continues in a clean context, with the old conversation kept as another session. The document can be audited and committed to Git, and any coding agent can pick it up.
- **Two ways to use it.** Full conversation in an interactive client, or one-shot questions over stdio with the output redirected to another program.

## Getting started

The host ships as a single executable and needs no prior install; start it with `npx`:

```console
$ npx -y @ai-zen/agents-host@alpha serve --port 8790
serving at ws://127.0.0.1:8790 (pid 41822, data root /home/you/.ai-zen)
logs: /home/you/.ai-zen/v2/logs/app.log
```

`serve` checks whether the host service of this data root is already running, starts it if not, and then exits. The background process is what actually serves; its output goes to the log file shown on the last line. To stop it, run `agents-host stop`. The data root defaults to `~/.ai-zen` and can be set with the `AI_ZEN_DIR` environment variable or the `--ai-zen-dir` option. Other subcommands are listed by `agents-host --help`.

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
| `packages/core` | Kernel: the behaviour of a single agent |
| `packages/sdk` | Business logic: domains, app assembly, plugins and the wire layer |
| `packages/host` | Host: CLI and product assembly (`agents-host`) |
| `packages/relay` | Relay: lets remote clients reach a host behind NAT |

## Documentation

- For users: [`docs/en/index.md`](docs/en/index.md) — getting started, the host, sessions, capabilities, settings, plugins, the SDK, ACP
- For developers: [`dev-docs/LEDGER.md`](dev-docs/LEDGER.md) (documentation map), [`dev-docs/TRD.md`](dev-docs/TRD.md) (design), [`dev-docs/DEVELOPING.md`](dev-docs/DEVELOPING.md) (build and test)
- Contributing: [`AGENTS.md`](AGENTS.md)

## License

MIT, see [`LICENSE`](LICENSE).
