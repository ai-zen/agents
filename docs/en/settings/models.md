# Model catalog

The model catalog contains endpoints, text models and image models. All of them live in the database, with the factory entries provided by code. When the catalog is read, database records are laid over the factory entries: **a database record wins for the same id**, and ids that exist only in the database come after the factory ones.

## Endpoints

The `endpoints` table in the database stores records by id:

| Field | Meaning |
|---|---|
| `id` / `name` / `description` | Identifier and display information |
| `baseUrl` | Request address; models under an endpoint without a `baseUrl` are not usable |
| `apiKey` | The key of that endpoint |
| `capabilities.filesApi` | Files API support: a local file is uploaded first and then referenced by file_id (enabled on the factory `deepseek` endpoint) |
| `headers` | Additional request headers |
| `providerSessionHeader` | Name of the header that carries the session identifier (used by the factory `opencode-go` endpoint as `x-opencode-session`) |

The factory endpoints are `openai` (`https://api.openai.com/v1`), `bigmodelcn` (`https://open.bigmodel.cn/api/paas/v4`), `deepseek` (`https://api.deepseek.com/v1`) and `opencode-go` (`https://opencode.ai/inference/go/v1`).

## Text models and image models

The `models` / `image_models` tables in the database store records by id:

| Text model field | Meaning |
|---|---|
| `id` / `name` | Identifier and display name |
| `endpointId` / `modelName` | The endpoint it belongs to and the model name that is sent to that endpoint |
| `family` | Protocol family, which selects the adapter used to send requests (see the table below) |
| `vision` | Whether the model accepts image input |
| `reasoningLevels` | The thinking levels the model offers (shown to users by the client) |
| `defaultParams` | Default request parameters; `maxOutputTokens`, `reasoningLevel`, `temperature` and `stop` are supported, and any other key is reported and ignored |
| `contextWindow` / `maxOutputTokens` | Declared values |
| `reasoningVisibility` | `text` / `summary` / `encrypted` |

Image model fields are `id` / `name` / `endpointId` / `modelName` / `defaultSize` / `defaultQuality`; model lists do not return a `custom` field (the flag appears only in the catalog document, marking that the database holds a record for the entry).

The factory text models are grouped by protocol family (the id prefix tells the endpoint apart): the OpenAI models use `openai-responses`, the Zhipu ones use `zhipu-chat`, the DeepSeek ones use `deepseek-chat`, and the `opencode-go` group uses `opencode-go-chat` for the most part, with `opencode-go:gpt-5.6-luna` and `opencode-go:gpt-6-luna` on `opencode-go-responses` and `opencode-go:claude-haiku-5-5` on `anthropic-messages`. The factory image models are `cogview-4`, `glm-image`, `cogview-3-flash` and `gpt-image-2`.

The `family` values supported in this version (that is, the return value of `familyNames()`):

| `family` | Adapter |
|---|---|
| `chat-completions` | Generic Chat Completions |
| `openai-chat` | OpenAI Chat Completions |
| `deepseek-chat` | DeepSeek Chat Completions |
| `zhipu-chat` | Zhipu Chat Completions |
| `openai-responses` | OpenAI Responses |
| `opencode-go-chat` | OpenCode Go (Chat route) |
| `opencode-go-responses` | OpenCode Go (Responses route) |
| `anthropic-messages` | Anthropic Messages |

A `family` outside that list answers `model-family-unsupported` when the model is resolved, listing the supported values.

## Factory entries and database records

- **Endpoints**: the factory endpoints can be changed (`models.endpoints.update` stores the change as a database record), but cannot be deleted (`endpoint-factory-managed`); deleting an endpoint that still carries text models or image models answers `endpoint-in-use`. When an `apiKey` is written and no `defaultModel` exists yet, the model marked `primary` on that endpoint becomes `defaultModel`.
- **Text models**: the factory models are decided by code and cannot be changed or deleted; models on a factory endpoint (the built-in catalog) cannot be created, changed or deleted at all (`model-on-catalog-endpoint`). To point a model at another address, change the `baseUrl` of its endpoint; to add a model, first create an endpoint of your own with `models.endpoints.create` and mount the model under it, after which it can be created, changed and deleted freely. `reset` restores a factory model to its factory definition and requires that the model still sits on its original factory endpoint (otherwise `model-reset-endpoint-mismatch`).
- **Image models**: creating your own is supported; factory models can be changed, but a factory id cannot be deleted (`image-model-factory-managed`, even after modification), while models you created can be deleted. `reset` restores a factory image model to its factory definition.
- When a text model is deleted, a `defaultModel` / `namingModel` that points at it is moved to the first remaining model on the same endpoint; `defaultMigrationModel` falls back to the factory default when no replacement is found; default values in project-level settings that point at the model are adjusted as well. The same applies to `defaultImageModel` when an image model is deleted.

## Catalog write procedures

| Group | Procedures |
|---|---|
| Endpoints | `models.endpoints.list` / `create` / `update` / `delete` |
| Text models | `models.text.list` / `create` / `update` / `delete` / `reset` |
| Image models | `models.image.list` / `create` / `update` / `delete` / `reset` |

After a write completes, the host reads the catalog again and refreshes the model choice of running sessions.

## Model resolution

1. `modelId` on the session record;
2. `modelId` on the agent definition;
3. `defaultModel` (read with workspace scope).

When none of the three levels resolves, `model-missing` is returned; an id that is not in the catalog, or an endpoint without a `baseUrl`, returns `model-missing` as well. Request parameters come from `defaultParams`; when the session provides a valid `thinkingLevel` (`off` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`), it overrides `reasoningLevel` in them, while an invalid value is reported and the request is sent with `defaultParams`.
