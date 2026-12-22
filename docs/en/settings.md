# Settings

There are two kinds of things here; do not read them as one:

- **Settings** are a handful of scalar cells, stored in two JSONC files (user level and project level);
- The **model catalog** (endpoints, text models, image models) is made of rows in the database, with ids and create/update/delete, of which the factory entries come from code.

Agent definitions (`agents/<id>.json`) and MCP configuration (`mcp.json`) live in their own files; they are covered at the end of this page and in [Capabilities](capabilities.md).

## Two JSONC layers

| Layer | File | `layer` in `settings.get` |
|---|---|---|
| Project level | `<project>/.ai-zen/settings.json` | `workspace` |
| User level | `<data root>/v2/settings.json` | `user` |
| Factory default | the `default` in code | `default` |

Reads go **project > user > factory**: the project file wins when it writes that cell, otherwise the user file, otherwise the factory value. Both files are JSONC, so comments are allowed. A broken file (unreadable, not an object, a syntax error with line and column) contributes zero cells and reports its own reason once; while a layer is broken, writing to it is refused (`config-unreadable`) instead of blindly overwriting the file. Unknown keys are reported by name and ignored on read.

## Every cell

Kernel and plugins together register these keys (`settings.get` lists `key` / `type` / `values` or `choices` / `range` / `default` / `label` / `value` / `layer` for each; the host translates `label` into the current language, so a client gets the text in its own language):

| Key | Type | Values / reference | Factory | What it controls |
|---|---|---|---|---|
| `language` | string | `en`, `zh` | `en` | The language of what the host outputs (notices, errors, prompts) |
| `autoTitle` | boolean | — | `true` | Whether a new session gets a generated name after its first answer |
| `maxToolOutput` | number | `min: 1` | `32768` | Maximum characters of a single tool call output given to the model |
| `abortedMessageStrategy` | string | `keep`, `drop` | `keep` | Whether content the model already produced is kept when a request is aborted |
| `abortedToolRoundStrategy` | string | `fill`, `drop` | `fill` | How an aborted tool round is handled |
| `defaultAgent` | string | reference `agents` | `default` | The agent definition used when none is named |
| `defaultModel` | string | reference `models`, may be empty | `null` | The model used when neither the session nor the definition names one |
| `defaultMigrationModel` | string | reference `models` | `deepseek-flash` | The model used for migration |
| `defaultImageModel` | string | reference `imageModels` | `cogview-4` | The image model used when none is named |
| `namingModel` | string | reference `models`, may be empty | `null` | The model used for automatic titling (empty means the session's own model) |
| `viewMode` | string | `detailed`, `brief` | `detailed` | The display level of terminal answers (detailed / brief) |
| `autoRefreshTools` | string | `inner-loop-start`, `outer-loop-start`, `off` | `inner-loop-start` | When tools, skills or MCP servers added on disk become visible to the model (registered by the `auto-refresh` plugin) |

Cells with `choices` are **references**: the id written has to exist in the catalog, otherwise `default-agent-missing` / `default-model-missing` / `default-image-model-missing`. On write, `null` means "back to default" (the cell is removed from the file), not a literal `null`.

## Reading and writing

```
settings.get { workspaceId? }  →  { settings: [ …one row per cell… ] }
settings.set { key, value, layer?, workspaceId? }  →  { settings: […] }
```

- `settings.set` writes the user layer by default; to write the project layer pass `layer: "workspace"` together with a `workspaceId` (without `workspaceId` it fails with input-invalid).
- `value: null` clears that cell in that layer (back to the next layer or the default).
- Before writing, the value is checked against the cell's type, value list and `range`; a mismatch fails with `input-invalid` and says what the field requires.
- By value, the two families stay apart: `settings.set` changes scalars only; the catalog is changed through its own routes (below), and deleting a model redirects the default references.

## Agent definitions `agents/<id>.json`

| Field | Meaning |
|---|---|
| `version` | Data format generation, currently `2`; **a file without it, or with another value, is not read** (the log says it looks like one left by an older version). If the default agent file is like that, startup fails and says how to move it away |
| `id` | Matches the file name (`agents/<id>.json`). An id may only contain letters, digits, dots, underscores and hyphens, and may not start with a dot, underscore or hyphen |
| `name` / `description` | Display name and description |
| `messages` | Preset messages, usually one `role: "system"`; this is how a new session's history starts |
| `modelId` | The bound model, may be empty (falls back to `defaultModel`) |
| `permissions` | The three-dimension whitelist: `tools` / `skills` / `mcps`, see [Capabilities](capabilities.md) |
| `tokenThresholds` | `{ handoff, guard }`, the two token lines; with `handoff` / `guard` installed both are required and `handoff` must be lower than `guard` |
| `custom` | The factory definition's `messages` follow the code; `custom: true` means this one was edited and must not be overwritten |
| `createdAt` / `updatedAt` | ISO times, written by the host |

Management goes through `config.agents.list` (no input, answers `{ definitions }`) / `get` (`{ agentId }`) / `create` (`{ definition }`) / `update` (`{ agentId, change }`) / `delete` (`{ agentId }`, answers `{ agentId }`) / `reset` (`{ agentId }`, restores the factory definition); everything but `list` and `delete` answers `{ definition }`. The `change` of `update` is merged into the stored document as a shallow top-level patch, and `id` cannot be changed.

## The model catalog

### Endpoints

The `endpoints` table keeps one row per id:

| Field | Meaning |
|---|---|
| `id` / `name` / `description` | Identity and display |
| `baseUrl` | Request address; models under an endpoint without a `baseUrl` are unusable |
| `apiKey` | The endpoint's key |
| `capabilities.filesApi` | Supports the Files API: local files are uploaded first and referenced by file_id (the factory `deepseek` endpoint has this on) |
| `headers` | Extra request headers |
| `providerSessionHeader` | The header name carrying the session identifier (the factory `opencode-go` uses `x-opencode-session`) |

The four factory endpoints: `openai` (`https://api.openai.com/v1`), `bigmodelcn` (`https://open.bigmodel.cn/api/paas/v4`), `deepseek` (`https://api.deepseek.com/v1`), `opencode-go` (`https://opencode.ai/inference/go/v1`).

### Text models and image models

The `models` / `image_models` tables keep one row per id:

| Text model field | Meaning |
|---|---|
| `id` / `name` | Identity and display name |
| `endpointId` / `modelName` | Which endpoint, and the model name expected there |
| `family` | Protocol family — decides which adapter sends the request (see the table below) |
| `vision` | Takes image input or not |
| `reasoningLevels` | The thinking levels offered for this model (for client-side choice) |
| `defaultParams` | Request parameter defaults; `maxOutputTokens`, `reasoningLevel`, `temperature` and `stop` are recognised, anything else warns and is ignored |
| `contextWindow` / `maxOutputTokens` | Declared values |
| `reasoningVisibility` | `text` / `summary` / `encrypted` |

Image model fields are `id` / `name` / `endpointId` / `modelName` / `defaultSize` / `defaultQuality`, and rows you created carry `custom: true` in listings.

Factory text models spread across families (the id prefix shows the endpoint): the OpenAI group defaults to `openai-responses`, the Zhipu group to `zhipu-chat`, the DeepSeek group to `deepseek-chat`, and the two `opencode-go:*` entries to `opencode-go-chat`. Four factory image models: `cogview-4`, `glm-image`, `cogview-3-flash`, `gpt-image-2`.

The `family` values this version supports (`familyNames()` is this table):

| `family` | Adapter |
|---|---|
| `chat-completions` | Generic Chat Completions |
| `openai-chat` | OpenAI Chat Completions |
| `deepseek-chat` | DeepSeek Chat Completions |
| `zhipu-chat` | Zhipu Chat Completions |
| `openai-responses` | OpenAI Responses |
| `opencode-go-chat` | OpenCode Go (Chat line) |
| `opencode-go-responses` | OpenCode Go (Responses line) |
| `anthropic-messages` | Anthropic Messages |

A `family` outside that table fails model resolution with `model-family-unsupported`, listing the supported ones.

### Factory rows and stored rows merged

The catalog is read by laying stored rows over the factory ones: **the stored row wins for a same id**, and extra stored ids come after. Who owns what:

- **Endpoints**: the four factory endpoints can be updated (`models.endpoints.update` records the change in the stored row) but not deleted (`endpoint-factory-managed`); deleting an endpoint still referenced by a model or image model fails with `endpoint-in-use`. When a key is filled in and no `defaultModel` is set yet, the model marked `primary` on that endpoint becomes `defaultModel`.
- **Text models**: the factory ones are decided by code and can be neither changed nor removed; models on a factory endpoint (a built-in catalog) can be neither created nor updated nor deleted (`model-on-catalog-endpoint`). To move traffic, change that endpoint's `baseUrl`; to add your own model, create your own endpoint with `models.endpoints.create` and put models under it — those you can manage freely. `reset` restores a factory model to its factory definition and requires it to still sit on the factory endpoint (`model-reset-endpoint-mismatch`).
- **Image models**: you can create your own; a factory one can be updated (and then carries `custom: true`), but a factory id cannot be deleted (`image-model-factory-managed`), while your own can. `reset` restores a factory one to its factory definition.
- Deleting a text model redirects `defaultModel` / `namingModel` to the first model left on the same endpoint, `defaultMigrationModel` to the factory default when nothing replaces it, and project-level settings pointing at it as well. Deleting an image model does the same for `defaultImageModel`.

Writing the catalog goes through these routes only:

| Group | Routes |
|---|---|
| Endpoints | `models.endpoints.list` / `create` / `update` / `delete` |
| Text models | `models.text.list` / `create` / `update` / `delete` / `reset` |
| Image models | `models.image.list` / `create` / `update` / `delete` / `reset` |

After a write the host rereads the catalog and refreshes the model choice of live sessions.

## Model resolution (recap)

1. `modelId` on the session row;
2. `modelId` on the agent definition;
3. `defaultModel` (read in the workspace scope).

With none of the three it fails with `model-missing`; an id missing from the catalog or an endpoint without a `baseUrl` fails the same way. Request parameters are the model's `defaultParams`, with a valid session `thinkingLevel` (`off` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`) overriding its `reasoningLevel`; an invalid value warns and goes out with `defaultParams`.

## Credentials

Two kinds of secrets live in different places:

| Secret | Where it lives | How it is used |
|---|---|---|
| Access token (clients connecting to the host) | the `credentials` table, SHA-256 only; the plaintext on loopback is in `<data root>/v2/run/token` | `agents-host token create / list / revoke`; clients send `token` |
| Endpoint key | the `apiKey` of that endpoint row | used by the host when it sends requests |

Details of access tokens are in [Host](host.md). `settings.json` holds neither.
