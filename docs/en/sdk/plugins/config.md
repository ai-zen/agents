# Configuration view (config)

The `config` plugin provides `app.config`: it lays the endpoint, text-model and image-model records from the store over the factory configuration and exposes the result as a read-only view that model resolution, sessions and assets read from. It is preinstalled on `App`; for the catalog fields and the write procedures, see [Model catalog](../../host/guide/settings.md).

## What it provides

| Item | Content |
|---|---|
| Exports | `ConfigPlugin`, `Config` (package root), and the types `ConfigEndpoint`, `ConfigModel`, `ConfigImageModel` |
| Plugin id | `config` |
| Service field | `app.config` (`Config`) |
| Dependency | `needs: ["store"]` |
| Routes, settings, data files | none |

`install` creates `new Config(app.seed.config, app.log, () => app.store, app.translator.t)`, puts it on `app.config` and then runs `await config.reload()`.

## Reading interface

| Member | Result |
|---|---|
| `config.endpoint(id)` | Resolved endpoint: `id`, `name`, `apiKey`, `baseUrl`, `description`, `capabilities`, `headers`, and an optional `providerSessionHeader` |
| `config.model(id)` | `{ model, endpoint }`; `undefined` when the model is missing, its endpoint is missing, or the endpoint's `baseUrl` is empty |
| `config.model(id).model` | `id`, `name`, `endpointId`, `modelName`, `family`, `vision`, `reasoningLevels`, `defaultParams`, and optional `contextWindow`, `maxOutputTokens`, `reasoningVisibility` |
| `config.imageModels` | The image models: `id`, `name`, `endpointId`, `modelName`, and optional `defaultSize`, `defaultQuality` |

## Merging and reloading the catalog

- Factory entries come from `app.seed.config` (by default `factoryDocuments()`), store records come from the `endpoints` / `models` / `imageModels` sub-stores of `app.store`. The same id takes the store record, and ids that only the store holds come after the factory entries.
- `reload()` reads the three groups again and replaces the results as a whole. It runs from this plugin's `install`, from the catalog write flow (after a `models.*` procedure writes to the store), and from `workspace.reload` when a workspace is re-read.
- Every `reload()` rebuilds the whole view, so changes made to the store elsewhere take effect on the next reload.

## Reading entries and logging warnings

Missing or misfitting fields are handled as listed below; each item is reported once per `reload()`:

| Situation | Handling |
|---|---|
| Unknown field in an entry | Warns `Cannot read {cell} of "{id}": unknown field, ignored` and ignores the field |
| An endpoint's `headers` is not an object | Warns; that endpoint's requests go without those headers |
| A header value of an endpoint is not a string | Warns with the header name and skips that header |
| An endpoint's `providerSessionHeader` is not a string | Warns and sends no session header; an empty string counts as not configured |
| A model's `reasoningVisibility` is outside `text` / `summary` / `encrypted` | Warns and declares no reasoning visibility |
| A model's `defaultParams` is not an object | Warns; that model's requests go without those defaults |
| `contextWindow` / `maxOutputTokens` is not a positive number | The field is ignored |

Entries without an `id` are skipped while reading and never reach the result.

## Use and configuration

- Preinstalled: `builtinPlugins()` includes `new ConfigPlugin()`, so `App` registers it on construction and installs it on `app.start()`.
- `needs: ["store"]`: while no storage service is installed the plugin is set aside; if the queue is exhausted without any plugin providing `store`, `app.start()` fails on the missing service. See [Plugins](index.md).
- Model resolution reads `config.model()`; the resolution order is described under [Context and models](../../host/guide/sessions.md).
- Replacing the store (for example with [Memory store](memory-store.md)) needs no change here: every reload reads from `app.store`.

## Uninstalling

The plugin has no `uninstall`: `app.unuse("config")` and `app.stop()` only remove the `app.config` field. The `models.*` procedures belong to the model catalog plugin and `config.agents.*` to the agent definitions plugin; catalog data stays in the store when this plugin is uninstalled.

## Related pages

- [Plugins](index.md): the plugin interface and assembly order
- [Model catalog](../../host/guide/settings.md): fields and write procedures for endpoints, text models and image models
- [Settings](../../host/guide/settings.md): the default fields that refer to catalog entries
- [Context and models](../../host/guide/sessions.md): the model resolution order
- [SDK](../reference.md): the factory configuration and embedding the host
