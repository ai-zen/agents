# Capabilities

The capabilities an agent can use (tools, skills and MCP servers) come from several sources, and the final list is decided at assembly time by permissions and session shape. This page covers how capabilities are assembled, permissions, refreshing and tool changes. For adding each kind of capability, see the sub-pages:

| Page | Contents |
|---|---|
| [Tools](tools.md) | Built-in tools and user tools |
| [Skills](skills.md) | `SKILL.md` directories and `load_skill` |
| [MCP](mcp.md) | MCP server configuration and runtime tools |

## Sources

The capabilities available to a session are not a fixed list but a set of candidates offered by several sources at assembly time. Sources register on `app.sources`; built-in plugins provide some and your own plugins can provide more:

| Source (`source.id`) | Provides | Plugin |
|---|---|---|
| `builtin` | Built-in tools | `builtin-tools` |
| `async-tasks` | `async_exec`, `async_timeout` | `async-tasks` |
| `user-tools` | `.js` / `.mjs` tool files on disk | `user-tools` |
| `skills` | Skills (the `skills` dimension) and `load_skill` | `skills` |
| `mcp` | MCP servers (the `mcps` dimension) and the runtime tools | `mcp` |
| `session-peers` | `create_session` and the other peer-session tools | `peer-sessions` |

Only one candidate per name survives: **the later-registered source wins** (the loser is named in the log).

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

- `allow` is an allow-list and `*` allows everything; `deny` is a deny-list and `*` denies everything.
- **A missing dimension denies everything**: when one of the three dimensions is absent, nothing is allowed in that dimension. When `permissions` is absent entirely, all three dimensions deny.
- A dimension that states both `allow` and `deny`, or neither: a warning is logged and the dimension denies everything. A definition written through `config.agents.create` / `config.agents.update` in that state is refused at the write with `agent-permission-ambiguous`.
- A top-level form split by dimension, `{ "allow": { "tools": [...], "skills": [...], "mcps": [...] } }`, is also accepted (`deny` likewise). When a dimension is written in the per-dimension form, that entry is used and the remaining dimensions use the top-level form. Writing both a top-level `allow` and a top-level `deny` logs a warning and denies everything.

Capabilities excluded by permissions **never reach the model's capability list** — the model cannot see them, rather than being refused after a call. Refusal reasons are recorded: in the log at assembly time and in the `report` of `host.diagnostics { sessionId }`:

| `why` | Meaning |
|---|---|
| `not-allowed` | Not in the allow-list |
| `denied` | Listed in the deny-list |
| `missing-domain` | A domain the tool requires (`assets` / `images` / `sessions` / `tasks`) is absent |
| `model-input` | The tool needs image/file input the current model does not accept |
| `excluded` | Excluded by session shape (one-shot calls only) |

## Assembly order

Assembly proceeds in this order:

1. Each source offers its candidates (a failing source is skipped with a warning);
2. Among equal names, only the later-registered source's candidate remains;
3. Availability: whether the `requires` domains exist and `requiresModelInput` is satisfied;
4. Permission check;
5. Shape filter: one-shot calls (`runtime.agent.runOnce`) exclude `create_session`, `read_session_status`, `post_message`, `wake_session`, `async_exec` and `async_timeout`;
6. The remaining candidates are instantiated.

Shape comes from `lineage`: `null` is `human`, anything else is `child`; neither excludes anything beyond the tools listed above, and only `one-shot` excludes those tools.

## Refreshing

After changing tool, skill or MCP files on disk:

- **Manual**: `workspace.reload { workspaceId }`. It re-reads the model catalog and config, re-reads agent definitions (`reread: { config, definitions }`), makes every source `forget` then `discover` this directory, and returns how much each source offered (`sources: [{ id, counts: { tools, skills, mcps }, failed }]`), how much is available (`available`), errors (`errors: [{ stage: "config" | "definitions", reason }]`) and the other workspaces that were not refreshed (`notRefreshed`). After the catalog is re-read, model choices of live sessions are refreshed too.
- **Automatic**: the `autoRefreshTools` setting has three values:

| Value | When rescanning happens |
|---|---|
| `inner-loop-start` (default) | At the start of every inner loop (before each request) |
| `outer-loop-start` | At the start of every batch |
| `off` | Never automatically |

Automatic rescans are deduplicated per workspace: one reload runs at a time per workspace, and later requests wait for it.

## Tool changes mid-session

A session's `tools` field is fixed at the first request and never reordered afterwards — reordering would invalidate the whole prefix cache. When a source changes mid-session (permissions edited, a tool added on disk, a tool's description changed), the host does not edit the list; it appends a hidden message:

| Table `session_tools` | Content |
|---|---|
| `sent` | The tool declarations sent with the first request |
| `told` | The list last reported to the model |

After a restart or reassembly, the host diffs the current tool list against `told`: when there are `added`, `replaced` or `removed` entries, it appends one hidden user message (source label `工具变更`) whose first sentence states that the `tools` field in requests deliberately stays old, and tells the model it may call names listed under `added` / `replaced` directly. `sent` is kept, as it is the list used in requests.

## Forms

An MCP server asking for parameters and a handoff asking for a mode use the same form mechanism:

- The host places one form on a session (one per session at a time), carrying `id`, `sessionId`, `message`, `requestedSchema` (a subset of JSON Schema: `string` / `number` / `integer` / `boolean` / `array`, with `enum`, `enumNames`, `min`/`max`, `default` and so on), `blocking`, optional `buttons` and `createdAt`.
- Clients read it with `form.list { sessionId }` (returning `{ forms }`) and answer with `form.answer { formId, answer: { action, content? } }` (returning `{ form }`); `action` is one of `accept`, `decline`, `cancel`.
- The session's live stream also delivers one `_form` frame carrying the current form.
- When nobody can fill it in (the session is gone, another form is already attached, the schema cannot be rendered), the host always answers `cancel` and does not queue. One-shot calls attach no form registry and always answer `cancel`.
