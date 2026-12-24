# Model catalog plugin (models)

The `models` plugin provides `app.models`: it reads the merged catalog of endpoints, text models and image models, offers the procedures that write the catalog, and resolves the model instance a session actually uses from the session, the agent definition and the settings. It is preinstalled on `App`; field meanings, factory entries and the resolution order are described in [Model catalog](../../host/guide/settings.md), while this page covers what the plugin itself provides and where its limits are.

## What it provides

| Item | Content |
|---|---|
| Exports | `ModelsPlugin`, `Models`, `modelsRoutes`, `ChatCompletionsModel`, `familyNames`, `listEndpoints`, `listImageModels`, `listModels`, `mergedEndpoints`, `mergedImageModels`, `mergedModels`, `modelById`, `resolveModel`, `endpointRowSchema`, `imageModelRowSchema`, `textModelRowSchema` and the types `EndpointRow`, `ImageModelRow`, `TextModelRow`, `ModelRequest`, `ResolvedModel` from the package root; the plugin directory also exports `MODEL_FAMILIES` and the type `ModelsDeps` |
| Plugin id | `models` |
| Service field | `app.models` (`Models`) |
| Routes | `models.endpoints.list` / `create` / `update` / `delete`, `models.textModels.list` / `create` / `update` / `delete` / `reset`, `models.imageModels.list` / `create` / `update` / `delete` / `reset` (`modelsRoutes`) |
| Tables | `endpoints`, `models`, `image_models`, each with an `id` and a `payload` column |
| Settings | Registers no field; writes change the values of `defaultModel`, `defaultImageModel`, `defaultMigrationModel` and `namingModel` |

`install` creates the `Models` instance, puts it on `app.models` and adds `modelsRoutes` to `app.routes`.

## Reading the catalog

`Models.endpoints()`, `textModels()` and `imageModels()` return the merged list: factory entries and database records are overlaid by `id`, a database record wins for the same `id`, and ids that exist only in the database come after the factory entries.

- The catalog document is assembled by `catalogDocument`: the three merged groups plus the current default values from the settings.
- In that document, an image model that has a record in the database carries `custom: true` (both entries created by you and modified factory entries); the flag is removed before the row reaches the database, so entries returned by `models.imageModels.list` have no `custom` field, and neither do entries of `models.textModels.list` or `models.endpoints.list`.

Model resolution is done by `resolveModel`, in the order: the `modelId` on the session row, the `modelId` of the agent definition, the `defaultModel` read in workspace scope; when all three are absent it answers `model-missing`, and so it does when the id is not in the catalog or its endpoint has no `baseUrl`. `modelById` resolves a given id and returns the model with its request parameters, and `familyNames()` returns the protocol family names currently supported.

## Writing the catalog

Every write procedure first builds the full document from the merged catalog, computes the new document, writes it, and then reloads the configuration (`app.config.reload()`) and refreshes the model choice of running sessions (`app.sessions.refreshModels()`). The procedure returns the updated list of that group.

| Group | Procedure | Notes |
|---|---|---|
| Endpoints | `models.endpoints.list` | `{ endpoints }` |
| Endpoints | `models.endpoints.create` | Input `{ endpoint }`; `endpoint.id` is required and must not collide |
| Endpoints | `models.endpoints.update` | Input `{ id, change }`; `change.id` may only equal `id`; when a non-empty `apiKey` is written and `defaultModel` is not set yet, the model marked `primary: true` on that endpoint becomes `defaultModel` |
| Endpoints | `models.endpoints.delete` | Input `{ id }`; answers `endpoint-in-use` while text or image models still hang on that endpoint |
| Text models | `models.textModels.list` | `{ models }` |
| Text models | `models.textModels.create` / `update` / `delete` | Input `{ textModel }`, `{ id, change }` or `{ id }`; every entry of `reasoningLevels` must be a level the kernel supports |
| Text models | `models.textModels.reset` | Restores a factory model to its factory definition |
| Image models | `models.imageModels.list` | `{ imageModels }` |
| Image models | `models.imageModels.create` / `update` / `delete` / `reset` | Same inputs as the text model group (creation takes `{ imageModel }`) |

When a text or image model is deleted, defaults that point at it move to the remaining entry on the same endpoint (`defaultModel`, `namingModel`, `defaultImageModel`), and `defaultMigrationModel` falls back to the factory value when no replacement exists on that endpoint; workspace-level defaults are adjusted as well.

## Limits and error codes

| Error code | Condition |
|---|---|
| `endpoint-id-missing` / `model-id-missing` / `image-model-id-missing` | A new entry has no non-empty `id` |
| `endpoint-exists` / `model-exists` / `image-model-exists` | The `id` of a new entry is already in the catalog |
| `endpoint-id-immutable` / `model-id-immutable` / `image-model-id-immutable` | `change.id` differs from the current `id` |
| `endpoint-missing` / `model-missing` / `image-model-missing` | The `id` to update, delete or reset is not in the catalog |
| `endpoint-factory-managed` | Deleting a factory endpoint |
| `endpoint-in-use` | Deleting an endpoint that models still refer to |
| `model-on-catalog-endpoint` | Creating, updating or deleting a text model on a factory endpoint, and deleting a factory text model |
| `model-endpoint-missing` / `image-model-endpoint-missing` | No endpoint given, or the endpoint is not in the catalog |
| `model-reasoning-level-unknown` | `reasoningLevels` holds a level the kernel does not support |
| `model-not-in-catalog` / `image-model-not-in-catalog` | The `id` to reset is not a factory entry |
| `model-reset-endpoint-mismatch` | The model to reset sits on a different endpoint than its factory definition |
| `image-model-factory-managed` | Deleting an image model whose id is a factory id (still refused after the entry has been modified) |
| `model-family-unsupported` | Resolving a model whose `family` this version does not support |

## Relation to settings, sessions and agent definitions

- Defaults live in the settings: writing and resetting `defaultModel`, `defaultImageModel`, `defaultMigrationModel` and `namingModel` goes through `app.settings`, see [Settings](../../host/guide/settings.md).
- Sessions call `resolveModel` when they are created, when the model is switched and when models are refreshed; the resolved `modelId` is stored on the session row, see [Context and models](../../host/guide/sessions.md).
- The `modelId` of an agent definition is the second resolution step, see [Agent definitions](../../host/guide/settings.md).
- The image model list is used by `generate_image`, and `app.config.imageModels` comes from the config plugin.

## Uninstalling

The plugin has no `uninstall`: `app.unuse("models")` and `app.stop()` remove the `models.*` routes and the `app.models` field, while catalog rows in the database and the configuration stay as they are. Without the plugin there are no catalog write procedures; exported helpers such as `resolveModel` can still be called from your own code, but you have to supply their dependencies.

## Related pages

- [Plugins](index.md): the plugin interface and assembly order
- [Model catalog](../../host/guide/settings.md): fields, factory entries and resolution
- [Settings](../../host/guide/settings.md): the two files holding the defaults
- [Context and models](../../host/guide/sessions.md): model choice and thinking level of a session
- [SQLite store](sqlite-store.md): the `endpoints`, `models` and `image_models` tables
- [Config plugin](config.md): merging and reloading `app.config`
