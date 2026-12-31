---
title: Settings, agent definitions and the model catalog
description: "How the two settings.json layers override each other, the settings you are most likely to change, agent definition files, the rules for creating and deleting catalog entries, and where access tokens and endpoint keys are kept"
locale: en
---

# Settings, agent definitions and the model catalog

This page describes the three kinds of configuration and the changes you are most likely to make: scalar settings in two JSONC files, agent definitions in `agents/<id>.json`, and the model catalog (endpoints, text models, image models) in the user-level JSONC file `<data root>/v2/models.json`. For the full field tables and validation rules see the [settings plugin](../../sdk/plugins/settings.md), [model catalog](../../sdk/plugins/models.md), [agent definitions](../../sdk/plugins/agents.md) and [credentials](../../sdk/plugins/credentials.md) references.

## The two layers

| Layer | File | `layer` in `settings.get` |
|---|---|---|
| Project-level | `<working directory>/.ai-zen/settings.json` | `workspace` |
| User-level | `<data root>/v2/settings.json` | `user` |
| Factory default | The defaults in code | `default` |

Reads take the value in the order **project, then user, then factory**. Both files are JSONC, so comments are allowed. When a layer cannot be read, is not an object or contains a syntax error, that layer provides no field at all (the error, with line and column, goes to the log), and writing to that layer returns `config-unreadable` without overwriting the file. Keys that are not recognised produce a warning and are ignored.

Writes go through `settings.set { key, value, layer?, workspace_id? }`: the user layer by default; the project layer needs `layer: "workspace"` together with a `workspace_id`. `value: null` removes the key from that layer, so the value falls back to the next layer or to the factory default. Before writing, the value is checked against the field type, its list of values and its range; a value that does not fit returns `input-invalid`.

## Settings you are likely to change

| Key | Values | Factory value | Effect |
|---|---|---|---|
| `language` | `en`, `zh` | `en` | Language of host output (notices, errors, hints) |
| `auto_title` | boolean | `true` | Whether a new session is named automatically after its first reply |
| `max_tool_output` | number | `32768` | Maximum characters of one tool call output that is given to the model |
| `default_agent` | agent definition id | `default` | The definition used when no agent is specified |
| `default_model` | model id, may be empty | `null` | The model used when neither the session nor the agent definition names one |
| `default_image_model` | image model id | `cogview-4` | The image model used when none is specified |
| `naming_model` | model id, may be empty | `null` | The model used for automatic naming; empty means the session's own model |
| `view_mode` | `detailed`, `brief` | `detailed` | Display level of replies in the terminal |
| `bell_on_idle` | boolean | `true` | Ring the terminal bell when a round ends or an answer is needed, if no key has been pressed for ten seconds |
| `child_reclaim_minutes` | number, from `0` | `10` | How many idle minutes a leaf session of a non-root branch gets before its agent is stopped in memory only (records and history are kept); `0` disables reclaim |
| `attend_silences_reply` | boolean | `true` | Whether viewing a child session (attending it) suppresses its automatic answer back to the parent session |
| `autoRefreshTools` | `inner-loop-start`, `outer-loop-start`, `off` | `inner-loop-start` | When tools, skills or MCP servers added to the directory become visible to the model |
| `keep_awake` | boolean | `true` | While any schedule is enabled, stops the system from entering idle sleep (the display can still turn off); turn it off to leave sleep to the system power settings |
| `aborted_strategy` | `keep`, `drop` | `keep` | Whether an interrupted round is kept in the next request (a missing tool result is supplied as an `abort` result carrying the reason) or dropped whole |
| `default_migration_model` | model id | `deepseek-flash` | The model used for migration |

`default_agent`, `default_model`, `default_image_model`, `naming_model` and `default_migration_model` are references: the id written must exist in the catalog, otherwise `default-agent-missing` / `default-model-missing` / `default-image-model-missing` is returned. The complete field table and the validation rules of each field are in the [settings plugin reference](../../sdk/plugins/settings.md).

## Agent definitions

Each definition is one file at `<data root>/v2/agents/<id>.json`, and the file name is the id (letters, digits, dots, underscores and hyphens only, and it may not start with a dot, an underscore or a hyphen). The fields you are most likely to use:

| Field | Meaning |
|---|---|
| `version` | Data format version, currently `2`; a file that is missing it or does not have `2` is not read |
| `name` | Display name; the id is used when it is missing |
| `description` | One line on what this definition is good at; keep it short — it is listed line by line in `create_session`'s `agent_id` parameter description |
| `messages` | Preset messages, of which at least one must have `role: "system"` (otherwise writing returns `agent-system-message-missing`); a new session's history starts with them |
| `model_id` | The bound model, may be empty (falls back to `default_model`); when given it must exist in the catalog, otherwise `agent-model-missing` |
| `model_params.reasoning_level` | The default thinking level of the sessions under this definition |
| `permissions` | Permissions on the three dimensions `tools` / `skills` / `mcps`, see [Capabilities and permissions](./capabilities.md) |
| `token_thresholds` | The token thresholds `{ handoff, guard }`, see [Sessions](./sessions.md) |
| `custom` | A factory definition's `messages` stay in sync with code; `custom: true` marks a definition that has been changed and is no longer synchronised |

Typical changes are replacing the system prompt, binding a model, narrowing permissions and adjusting thresholds. Write them with `agents.update { agent_id, change }` (a shallow top-level merge into the existing definition; `id` cannot be changed); `agents.list` / `get` / `create` / `delete` cover the other operations, and `agents.reset { agent_id }` restores a factory definition to its factory content. You can also edit the file directly — `workspace.reload` re-reads agent definitions as well.

The factory ships three definitions: `default` (the default assistant: handles simple tasks itself and hands complex ones to another session), `router` (does only reading and quick read-only checks itself and hands everything else to other sessions; reuses a session only when the task is directly related, otherwise opens a new one) and `worker` (only executes tasks; its tool permissions deny `create_session`). The start-up bootstrap ensures a file exists for each preinstalled definition: a missing one is written, a broken one is renamed for archival and written back, a `custom: true` definition is left alone, and any other definition whose messages differ gets the factory messages synced.

After a definition changes, the host restarts the running sessions under it with the new definition: the round in progress is interrupted and queued messages are kept, and **the new system prompt applies only to sessions created afterwards**. For field validation and error codes see the [agent definitions reference](../../sdk/plugins/agents.md).

## The model catalog

The model catalog contains endpoints, text models and image models and lives in `<data root>/v2/models.json` (JSONC, comments allowed, mode `0600`) with the shape `{ "endpoints": [...], "text_models": [...], "image_models": [...] }`; each row is a record object (`id` plus that group's fields). Factory entries live in code, and when the catalog is read file rows are laid over the factory entries by `id`: a row with the same `id` is an override, other ids are custom entries, and ids only in the file come after the factory entries; when the file does not exist only the factory entries are provided. If the file cannot be read, is not an object or has a syntax error, the error is logged, the catalog provides the factory entries only, and writes answer `config-unreadable` without overwriting the original file. The key fields of an endpoint are `base_url` and `api_key`, and the models under an endpoint without a `base_url` are not usable. The key fields of a model are `endpoint_id`, `model_name` and `family` (which selects the adapter that sends the request); image models also carry `default_size` and `default_quality`.

The factory endpoints already provide an address, so only `api_key` is missing: OpenAI (`openai`), Anthropic (`anthropic`), Google Gemini (`google`), Zhipu (`bigmodelcn`), DeepSeek (`deepseek`), Moonshot Kimi (`moonshot`), Alibaba Cloud DashScope (`dashscope`), MiniMax (`minimax`), xAI (`xai`), OpenRouter (`openrouter`) and OpenCode Go (`opencode-go`). When a key is written and `default_model` is still unset, the host makes the model marked `primary` on that endpoint the `default_model`:

```ts
await client.models.endpoints.update.mutate({ endpoint_id: "deepseek", change: { api_key: "sk-…" } });
```

Adding models follows these rules:

- **Text models**: a model on a factory endpoint can never be created, changed or deleted (`model-on-catalog-endpoint`). To point a model at another address, change the `base_url` of the endpoint; to add a model, create an endpoint of your own with `models.endpoints.create` and mount the model under it, after which it can be created, changed and deleted freely.
- **Image models**: you can create your own; factory image models can be changed, but a factory id cannot be deleted (`image-model-factory-managed`, even after it has been changed), while an image model you created can be deleted.
- **Endpoints**: factory endpoints can be changed but not deleted (`endpoint-factory-managed`); deleting an endpoint that still carries text models or image models returns `endpoint-in-use`.
- **`reset`**: restores an entry to its factory definition. `reset` on a text model requires that the model still sits on its original factory endpoint, otherwise `model-reset-endpoint-mismatch`; entries outside the factory ids have no definition to restore.
- **What a deletion adjusts**: when a text model is deleted, a `default_model` or `naming_model` that points at it is moved to the first remaining model on the same endpoint, and when no other model is left on that endpoint both fields become unset again. `default_migration_model` falls back to the factory default when no replacement is found. References to the model in project-level settings are adjusted as well, and the same applies to `default_image_model` when an image model is deleted.

Model lists do not return a `custom` field. Writes go through a temporary file and a rename and leave mode `0600`; once a catalog write completes, the host reads the catalog again and refreshes the model choice of running sessions. The read and write procedures are listed in the [model catalog reference](../../sdk/plugins/models.md).

## Credentials

| Credential | Where it is kept | How it is used |
|---|---|---|
| Access token (a client connecting to the host) | The `credentials` table in the database, keeping only the SHA-256 digest; on this machine the plaintext is in `<data root>/v2/run/token` (mode `0600`) | `agents-host token create / list / revoke`; a client carries `token` in the handshake |
| Endpoint key | The `api_key` of that endpoint record in `<data root>/v2/models.json` (file mode `0600`) | Used by the host when it sends a model request |

Neither kind of credential is kept in `settings.json`. Creating, listing and revoking tokens is described under [Running the host](./index.md); a local token is written automatically only while the data root listens on a loopback address, and other devices need tokens created for them. For the details of the credentials implementation see the [credentials reference](../../sdk/plugins/credentials.md).
