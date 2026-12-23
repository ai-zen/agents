# Agent definitions

An agent definition describes the identity and behaviour of an agent: the system prompt, the bound model, permissions and thresholds. Each definition is a separate file under `<data root>/v2/agents/<id>.json`.

## Fields

| Field | Meaning |
|---|---|
| `version` | Data format version, currently `2`; **a file whose version is missing or not `2` is not read** (the log notes that the file may come from an older version). When the default agent definition is in that state, start-up fails and states how to remove it |
| `id` | Matches the file name, at `agents/<id>.json`. An id may contain letters, digits, dots, underscores and hyphens, and may not start with a dot, an underscore or a hyphen |
| `name` / `description` | Display name and description |
| `messages` | Preset messages, usually one with `role: "system"`; a new session's history starts with them |
| `modelId` | Bound model, may be empty (in which case `defaultModel` applies) |
| `modelParams` | Default request parameters at the definition level: currently `reasoningLevel` (one of the thinking levels the kernel accepts), used as the default thinking level for sessions under this definition. A session's own `thinkingLevel` takes precedence when set; when the session does not set it, this value applies, and when it is absent the model's `defaultParams.reasoningLevel` applies. Writes are validated: `modelParams` must be an object and `reasoningLevel` must be a level the kernel accepts, otherwise `agent-model-params-invalid` is returned |
| `permissions` | Allow/deny lists for three dimensions: `tools` / `skills` / `mcps`; see [Permissions](../capabilities/index.md#permissions) |
| `tokenThresholds` | The token thresholds `{ handoff, guard }`; with `handoff` installed `handoff` must be a number, with `guard` installed `guard` must be a number, and when both are given `handoff` must be smaller than `guard` |
| `custom` | The `messages` of a factory definition are kept in sync with code; `custom: true` marks a definition that has been changed and is no longer synchronised |
| `createdAt` / `updatedAt` | ISO timestamps that the host writes to the file |

## Management procedures

| Procedure | Effect |
|---|---|
| `config.agents.list` | No arguments; returns `{ definitions }` |
| `config.agents.get { agentId }` | Returns one definition |
| `config.agents.create { definition }` | Creates a definition |
| `config.agents.update { agentId, change }` | Changes a definition; `change` is merged into the existing definition at the top level, and `id` cannot be changed |
| `config.agents.delete { agentId }` | Deletes a definition and returns `{ agentId }` |
| `config.agents.reset { agentId }` | Restores the factory definition |

Except for `list` and `delete`, these procedures return `{ definition }`.

After a definition is changed, the host restarts the running sessions under that definition with the new one; the new system prompt applies only to sessions created afterwards (see [Context and models](../sessions/context.md)).
