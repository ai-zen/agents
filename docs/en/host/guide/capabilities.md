---
title: Capabilities and permissions
description: "Where an agent's capabilities come from, adding built-in tools, user tools, skills and MCP servers, the allow/deny permission rules, when changes take effect, and answering forms"
locale: en
---

# Capabilities and permissions

This page explains where the capabilities an agent can use come from, how to add them, how to restrict them, and how to make a change take effect; forms, the single channel for asking a user to answer, are covered here too. For the details of each kind of capability see the [built-in tools](../../sdk/plugins/builtin-tools.md), [user tools](../../sdk/plugins/user-tools.md), [skills](../../sdk/plugins/skills.md) and [MCP](../../sdk/plugins/mcp.md) references.

## Where capabilities come from

The capabilities of a session are not a fixed list but a set of candidates offered by several sources at assembly time: built-in tools, background task tools, user tools, skills, MCP servers, peer-session tools, schedule tools and session retrieval tools, each provided by one plugin. Only one candidate per name survives, and **the later-registered source wins**; the source that loses is named in the log.

Assembly proceeds in this order: each source offers its candidates, duplicates by name are removed, availability is checked (whether the required domain exists and whether the model accepts the input), permissions are applied, the session shape is applied (one-shot calls exclude peer-session tools, background task tools, schedule tools and session retrieval tools), and the remaining candidates are instantiated.

## Built-in tools

The built-in tools have no prefix in their names, and whether one is available depends on the conditions it declares and on permissions:

| Tool | Purpose |
|---|---|
| `cwd` | Returns the working directory of the session |
| `read` | Reads a file or a range of it; with no range given and a file over 300 KiB, the read is refused and the file size is stated |
| `inspect_file` | Returns only the structure of a file (line count, character count, line endings and so on); streams, with no size limit |
| `write` | Writes a file, creating missing parent directories |
| `edit` | Replaces exactly one place; with `is_replace_all` true, replaces every match |
| `batch_edit` | Applies several replacements in one call; a replacement that does not match reports why while the others still land |
| `exec` | Runs a command in the working directory of the session; `timeout` is required, in milliseconds and at most 10000 (use `async_exec` for longer commands) |
| `spawn` | Starts a command and returns the process id at once, without exit code or output |
| `view_image` | Sends a local image to the model as an asset; remote URLs and `file://` are not supported, so the image has to be downloaded first |
| `generate_image` | Generates an image from a description and returns it as an asset, without a URL or a path |

The arguments, results and command execution of each tool are described in the [built-in tools reference](../../sdk/plugins/builtin-tools.md). `view_image` requires a model that accepts image input and an asset domain (`assets`); `generate_image` requires an asset domain and a configured image model; the background task tools require the task domain (`asyncTasks`).

## Session retrieval tools

The source `session-search` of the `search` plugin offers two read-only tools (they require the `sessions` domain, are offered only to agents that belong to a session, and are excluded from one-shot calls):

| Tool | Purpose |
|---|---|
| `find_session_content` | Searches message bodies in the current workspace (archived sessions included) or in this session's handoff chain, returning snippets with `session_id` / `message_id` |
| `read_session_content` | Reads one message and its surrounding context by `session_id` + `message_id` (hidden messages included) |

The default search range includes archived sessions and there is no cross-workspace range; for details and arguments see the [search plugin reference](../../sdk/plugins/search.md).

## Schedule tools

The source `schedules` of the `schedules` plugin offers four tools (they require the `schedules` domain and are excluded from one-shot calls):

| Tool | Purpose |
|---|---|
| `schedule_create` | Creates a schedule; the default target is the caller's own session, or a new session opened when it fires |
| `schedule_list` | Lists the schedules created by the caller |
| `schedule_update` | Changes the message, rule, enabled switch or target of one of the caller's schedules |
| `schedule_delete` | Deletes one of the caller's schedules |

The tools only see, update and delete schedules whose `created_by` is the caller's session id; for details see the [schedules reference](../../sdk/plugins/schedules.md).

## User tools

A `.js` or `.mjs` file in `<project>/.agents/tools/` or `<data root>/v2/tools/` provides one tool:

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

A default-exported tool object (`name`, `description`, `parameters`, `call`) or a `{ function, callback }` pair is accepted as well. On load: a file with no `export` in its source is not executed; imports time out after 5 seconds; `console.log` / `info` / `debug` are redirected to stderr, and `process.exit` / `abort` are blocked and treated as a load failure. A file that fails to load, has an unrecognised shape or conflicts with an existing tool name is logged and skipped without affecting the other files. For details see the [user tools reference](../../sdk/plugins/user-tools.md).

## Skills

A skill supplies working instructions on demand. A skill is a directory whose name is the skill id and which contains a `SKILL.md`; directories are searched from nearest to farthest — `<project>/.ai-zen/skills`, `<project>/.agents/skills`, `<data root>/v2/skills`, `~/.agents/skills` — and the nearer one wins for equal names.

Skills **do not enter the capability list of the model**; instead they appear in the description of `load_skill` (one line of summary each). The body is read only when the model calls `load_skill { name }`, so only the bodies of skills actually used enter the context. Skills also serve as handoff templates: a handoff looks for a skill with the id `handoff` and uses a built-in template when there is none. The data root ships one official skill, `ai-zen`, written at host start into `<data root>/v2/skills/ai-zen/` and left untouched when the directory already exists: it describes where and how to change this runtime, for an Agent to load with `load_skill`. For details see the [skills reference](../../sdk/plugins/skills.md).

## MCP

MCP servers provide external tools and resources to the agent. Configuration comes from five layers, with the earlier layer winning:

| Layer | File | Writable by the host |
|---|---|---|
| `workspace` | `<project>/.mcp.json` | No |
| `workspaceAiZen` | `<project>/.ai-zen/mcp.json` | Yes |
| `workspaceAgents` | `<project>/.agents/mcp.json` | No |
| `user` | `<data root>/v2/mcp.json` | Yes |
| `userAgents` | `~/.agents/mcp.json` | No |

The file format is `{ "mcp_servers": { "<name>": … } }`:

```json
{
  "mcp_servers": {
    "demo": { "command": "node", "args": ["./server.mjs"], "env": { "TOKEN": "…" } },
    "remote": { "type": "http", "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer …" } }
  }
}
```

Without an explicit transport, an entry with `command` is treated as `stdio` and one with `url` as `http`; `disabled: true` takes the entry out of the candidates (deleting an entry lets an equally named entry in a farther layer take effect again). The tools of a connected server do not enter the capability list one by one; they are reached through `load_mcp`, `call_mcp_tool`, `read_mcp_resource` and the task tools, and a server name and a tool name can also be joined into the alias `mcp__<server>__<tool>`. Read and write the configuration with `mcp.servers.list` / `mcp.servers.update` / `mcp.servers.delete`; all three write to the two writable layers only. For details see the [MCP reference](../../sdk/plugins/mcp.md).

## Permissions

`permissions` in an agent definition has three dimensions: `tools`, `skills` and `mcps`. Each dimension states either `allow` or `deny`; any other form does not count:

```json
{
  "permissions": {
    "tools": { "allow": ["*", "greet"] },
    "skills": { "deny": ["handoff"] },
    "mcps": { "allow": ["socket-pty"] }
  }
}
```

- `allow` is an allow-list, and `*` means everything is allowed; `deny` is a deny-list, and `*` means everything is denied.
- **A dimension that is not written denies everything in it**: when a dimension is missing, nothing is allowed in that dimension; when `permissions` is absent entirely, all three dimensions deny.
- A dimension that gives both `allow` and `deny`, or neither, produces a warning when the definition is read and is then treated as denying everything in that dimension; writing that form through `agents.create` / `agents.update` returns `agent-permission-ambiguous`.
- The per-dimension top-level form `{ "allow": { "tools": […], "skills": […], "mcps": […] } }` is also accepted (`deny` likewise): when a dimension has a rule in the per-dimension form, that rule is used for it.

Capabilities excluded by permissions **never enter the capability list of the model**: the model cannot see them, rather than being refused after calling them. The reason is written to the log and can be read with `host.diagnostics { session_id }`: `not-allowed` (not in the allow-list), `denied` (in the deny-list), `missing-domain` (the domain it requires does not exist), `image-models-missing` (no image model in the catalog), `model-input` (the model does not accept the input it needs) and `excluded` (excluded by shape in a one-shot call).

## Making a change take effect

After you change tool, skill or MCP files on disk, a manual refresh or automatic refresh makes the new list take effect:

- **Manual refresh**: run `/reload` in the terminal client, or call `workspace.reload { workspace_id }`. It re-reads the model catalog and agent definitions, lets every source rescan the directory, and returns how many candidates each source offered, how many are available, and the errors; after the model catalog has been re-read, the model choices of running sessions are refreshed too.
- **Automatic refresh**: the `autoRefreshTools` setting is `inner-loop-start` (the default: rescan before every request), `outer-loop-start` (at the start of every batch) or `off` (no automatic rescanning). Automatic rescans are deduplicated per workspace, so a workspace runs one refresh at a time.

When the tool list changes there are two ways to handle it:

- **Incremental hint (`hint`, the default)**: the tool list a session settled on at its first request is never reordered mid-session (reordering would invalidate the prefix cache); the host compares the current list with the list last reported to the model and appends a hidden message stating which tools were added, replaced or removed.
- **Force refresh (`refresh`)**: the frozen tool list is replaced outright with the current assembly and no diff message is appended, so the next request's `tools` is the current list.

Restarting a session because its agent definition changed, and a handoff swap, use force refresh; source changes (`workspace.reload`, automatic refresh) use the incremental hint by default, and `workspace.reload` accepts `tool_change: "refresh"` to force a refresh. `wake` / `restart` also accept `tool_change` (default `hint`). For details see the [automatic refresh reference](../../sdk/plugins/auto-refresh.md).

## Forms

An MCP server asking for arguments and a handoff asking which mode to use share one form mechanism: the host places a form on the session (one at a time per session) carrying `message`, `requestedSchema` (a subset of JSON Schema), `blocking` and optional buttons. Clients read the attached form with `form.list { session_id }` and answer it with `form.answer { form_id, answer: { action, content? } }`, where `action` is `accept`, `decline` or `cancel`; the session's live stream also carries a `_form` frame. When the form cannot be presented or nobody answers, the host answers `cancel` on your behalf. For details see the [form reference](../../sdk/plugins/form.md).
