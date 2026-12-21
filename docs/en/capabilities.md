# Capabilities

What a session can use is not a fixed list: it is **candidates reported by several sources at assembly time**. Sources register on `app.sources`, and they can come from built-in plugins or from your own.

| Source (`source.id`) | Reports | From which plugin |
|---|---|---|
| `builtin` | The ten built-in tools | `builtin-tools` |
| `async-tasks` | `async_exec`, `async_timeout` | `async-tasks` |
| `user-tools` | `.js` / `.mjs` tool files on disk | `user-tools` |
| `skills` | Skills (`skills` dimension) and `load_skill` | `skills` |
| `mcp` | MCP servers (`mcps` dimension) and the runtime tools | `mcp` |
| `session-peers` | `create_session` and the other three | `peer-sessions` |

Only one candidate per name survives: **the source registered later wins** (the loser is named in the log).

## Built-in tools

Ten built-in tools with bare names; whether one enters the list is decided by the conditions the tool declares and the permission in force:

| Tool | What it does |
|---|---|
| `cwd` | Reports the working directory of this session |
| `read` | Reads a file or a range of it; without a range anything over 300 KiB is refused with its size; a read over the output limit returns a warning instead of the content, so pass a range to fetch in chunks |
| `inspect_file` | Reports structure without reading content: line count, character count, the longest line's column count and line index, average column count, line endings (LF / CRLF / mixed); streaming scan, no size limit |
| `write` | Writes a file, creating missing parent directories |
| `edit` | Replaces one exact match, or all of them with `isReplaceAll` |
| `batch_edit` | Many replacements in one call: applied in order, each against the content the earlier ones produced; a non-matching entry comes back with its reason while the others still land |
| `exec` | Runs a command in the session's working directory and returns output and exit code; `timeout` is required; each call starts a new process, so a directory change does not carry over; on Windows it runs in PowerShell |
| `spawn` | Starts a command and returns at once with the pid only, no exit status and no output; use it for long-running things and redirect output to a file yourself |
| `view_image` | Turns a local image into an asset and sends it to the model; remote URLs and `file://` are not supported — download first |
| `generate_image` | Generates an image from a description and returns it as an asset; no URL and no file path come back |

`view_image` declares that it needs a model accepting image input, so it is not in a non-vision model's candidate list; `generate_image` declares it needs the `images` domain and is likewise absent when there is no image model. `async_exec` and `async_timeout` declare the `tasks` domain.

## Skills

A skill is a directory with a `SKILL.md` inside; the directory name is the skill id. Four directories, **nearest first**, and the nearer layer wins on a name clash:

1. `<project>/.ai-zen/skills`
2. `<project>/.agents/skills`
3. `<data root>/v2/skills`
4. `~/.agents/skills`

Frontmatter recognises `name`, `description`, `license`, `compatibility`, `metadata`. A skill without a `name` does not count, and a directory whose `SKILL.md` cannot be read is skipped and named.

Skills **do not enter the model's capability list**. They enter the parameter description of the `load_skill` tool (one line per skill: id and `description`). When the model actually follows a skill it calls `load_skill { name }` and gets back four things: the body, the absolute path of the skill's directory, the list of files in that directory, and a block marked `--- Skill content starts ---`. Only the bodies actually used enter the context.

Skills play one more role: they are the handoff template. `handoff` looks for a skill with the id `handoff`; without one it uses the built-in fallback template.

## MCP

### Five files, five layers

| Layer (`McpLayer`) | File | Writable by the host |
|---|---|---|
| `workspace` | `<project>/.mcp.json` | no |
| `workspaceAiZen` | `<project>/.ai-zen/mcp.json` | yes |
| `workspaceAgents` | `<project>/.agents/mcp.json` | no |
| `user` | `<data root>/v2/mcp.json` | yes |
| `userAgents` | `~/.agents/mcp.json` | no |

The earlier layer wins (the nearer one speaks). The file shape is `{ "mcpServers": { "<name>": { … } } }`:

```json
{
  "mcpServers": {
    "demo": { "command": "node", "args": ["./server.mjs"], "env": { "TOKEN": "…" } },
    "remote": { "type": "http", "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer …" } }
  }
}
```

The transport is the first recognised of `type`, `transport`, `transportType` (`stdio` / `http` / `sse`); with none of them, a `command` means `stdio` and a `url` means `http`. `disabled: true` keeps the entry out of the candidates — disabling is written in the field, not by deleting the entry (deleting it lets a same-named one further away come alive again). Entries with no recognisable transport are skipped.

Management goes through `config.mcp.list` / `config.mcp.update` / `config.mcp.delete` (all take `workspaceId`); they only write the two writable layers above and answer `not-writable` for the others.

### At runtime

Tools of a connected server do not enter the list one by one. The tools on offer are these five:

| Tool | What it does |
|---|---|
| `load_mcp` | Connects a server and reads its tools, resources and skills; `include_manifest: false` connects without fetching them |
| `call_mcp_tool` | Calls one tool by server and tool name with arguments |
| `read_mcp_resource` | Reads one resource |
| `get_mcp_task_result` | Fetches the result of a long task |
| `cancel_mcp_task` | Cancels a long task |

Server and tool names can also be joined into the alias `mcp__<server>__<tool>`; when the model calls a name nobody knows, the `unknown-tool-hint` plugin recognises that alias and proxies the call, otherwise it answers that there is no such tool (and hints at the MCP route when servers exist).

When an MCP server's long task reaches a terminal state, a high-priority message is pushed into the session that started it (source label `mcp:<server>`), telling the model to fetch the result with `get_mcp_task_result`; if that session is gone the notice is dropped.

## User tools

A `.js` / `.mjs` file under `<project>/.agents/tools/` or `<data root>/v2/tools/` hands over one tool:

```js
// <project>/.agents/tools/greet.mjs
export default {
  function: {
    name: "greet",
    description: "Returns a greeting",
    parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  exec: async (args) => `Hello, ${args.name}!`,
};
```

A default export that is a tool object itself (`name` / `description` / `parameters` / `call`) or `{ function, callback }` is recognised too.

What loading does:

- A file whose source has no `export` is not evaluated: it is skipped and named;
- Evaluation times out after 5 seconds; `console.log` / `info` / `debug` are redirected to stderr; `process.exit` / `abort` are intercepted so that only that one file fails to load;
- A failed load, an unrecognised shape or a tool name clashing with an already loaded one is named in the log and that file is skipped.

## Permissions are three dimensions

`permissions` on an agent definition has three cells: `tools`, `skills`, `mcps`. Each cell holds either `allow` or `deny`; anything else does not count:

```json
{
  "permissions": {
    "tools": { "allow": ["*", "greet"] },
    "skills": { "deny": ["handoff"] },
    "mcps": { "allow": ["socket-pty"] }
  }
}
```

- `allow` is a whitelist, `*` means everything; `deny` is a blacklist, `*` means nothing.
- **An absent cell allows nothing**: leave one of the three out and that dimension allows nothing at all. A definition without `permissions` allows nothing in any dimension.
- A cell with both `allow` and `deny`, or with neither, warns and allows nothing in that dimension.
- A top-level `{ "allow": { "tools": [...], "skills": [...], "mcps": [...] } }` (or the `deny` shape) is accepted as the default for dimensions that have no cell of their own; a top-level `allow` together with `deny` warns and denies everything.

What permissions refuse **does not enter the model's capability list** — the model does not see it, instead of being refused after calling it. The reason is still recorded: one log line at assembly, and the `report` of `host.diagnostics { sessionId }`:

| `why` | Meaning |
|---|---|
| `not-allowed` | Not in the whitelist |
| `denied` | In the blacklist |
| `missing-domain` | The domain the tool needs (`assets` / `images` / `sessions` / `tasks`) is absent |
| `model-input` | The tool needs image or file input and the model does not take it |
| `excluded` | Excluded by the shape of the session (one-shot calls only) |

## The order of assembly

Assembly runs in this order:

1. Every source reports its candidates (a failing source is skipped with a warning);
2. Same-named candidates keep only the later-registered source's;
3. Availability: whether the `requires` domain exists, whether the model takes `requiresModelInput`;
4. The permission verdict;
5. Shape: a one-shot call (`runtime.agent.runOnce`) drops `create_session`, `read_session_status`, `post_message`, `wake_session`, `async_exec` and `async_timeout`;
6. The survivors are instantiated.

The shape comes from `lineage`: `null` is `human`, anything else is `child`; neither excludes anything beyond the six above, only `one-shot` does.

## Refresh

After changing tool, skill or MCP files on disk:

- **Manually**: `workspace.reload { workspaceId }`. It re-reads the catalog and configuration, re-reads agent definitions (`reread: { config, definitions }`), lets every source `forget` and `discover` that directory again, then answers how much each source reported (`sources: [{ id, counts: { tools, skills, mcps }, failed }]`), how much is available (`available`), the errors (`errors: [{ stage: "config" | "definitions", reason }]`) and which other workspaces were not refreshed (`notRefreshed`). When the catalog was re-read, the live sessions' model choices are refreshed too (`refreshModels`).
- **Automatically**: the setting `autoRefreshTools` has three tiers:

| Tier | When a rescan happens |
|---|---|
| `inner-loop-start` (default) | At the start of every inner loop (before every request) |
| `outer-loop-start` | At the start of every batch |
| `off` | Never |

Automatic rescans are deduplicated per workspace: only one reload runs at a time for a workspace and later calls wait for it.

## Tools swapped mid-session

A session's `tools` field is fixed at the first request and is not reordered afterwards — reordering would invalidate the whole cached prefix. When sources change mid-session (permissions edited in config, a tool added on disk, a tool's description changed), the host does not change the list; it appends a hidden message instead:

| `session_tools` | What it is |
|---|---|
| `sent` | The tool declarations that went out with the first request |
| `told` | The list last told to the model |

After a restart or assembly the host diffs the current tool list against `told`: with anything `added`, `replaced` or `removed` it appends a hidden user message (source label for tool changes) whose first sentence says the `tools` field of the request is stale on purpose, and tells the model it may call the names listed under `added` / `replaced` directly. `sent` is kept as it was, which is the stale list in the request.

## Forms

When an MCP server asks a person something, or handoff asks the user which mode to use, both use the same forms:

- The host hangs a form on the session (one per session at a time). It carries `id`, `sessionId`, `message`, `requestedSchema` (a subset of JSON Schema: `string` / `number` / `integer` / `boolean` / `array`, with `enum`, `enumNames`, `min`/`max`, `default` and so on), `blocking`, optional `buttons`, and `createdAt`.
- Clients read it with `form.list { sessionId }` (answers `{ forms }`) and answer it with `form.answer { formId, answer: { action, content? } }` (answers `{ form }`), where `action` is `accept`, `decline` or `cancel`.
- The session's live stream also carries a `_form` frame with whatever form is hanging there.
- With nobody able to fill it in (no session, another form already hanging there, a schema that cannot be drawn as a form) the host answers `cancel` and does not queue. A one-shot call has no form registry and always answers `cancel`.
