# Model catalog plugin (models)

The `models` plugin provides `app.models`: it reads the merged catalog of endpoints, text models and image models from `<data root>/v2/models.json` and the factory entries, offers the procedures that write the catalog, and resolves the model instance a session actually uses from the session, the agent definition and the settings. It is preinstalled on `App`; field meanings, factory entries and the resolution order are described in [Model catalog](../../host/guide/settings.md), while this page covers what the plugin itself provides and where its limits are.

## What it provides

| Item | Content |
|---|---|
| Exports | `ModelsPlugin`, `Models`, `modelsRoutes`, `ChatCompletionsModel`, `familyNames`, `listEndpoints`, `listImageModels`, `listModels`, `merged`, `modelById`, `resolveModel`, `modelsFileAt`, `parseModelsDocument`, `writeModelsDocument`, `endpointRowSchema`, `imageModelRowSchema`, `textModelRowSchema` and the types `ModelsDocumentRows`, `ModelsFile`, `ModelsParse`, `EndpointCapabilities`, `EndpointRow`, `ImageModelRow`, `TextModelRow`, `TextModelWithEndpoint`, `ModelRequest`, `ResolvedModel` from the package root; the plugin directory also exports `MODEL_FAMILIES` and the type `ModelsDeps` |
| Plugin id | `models` |
| Service field | `app.models` (`Models`) |
| Routes | `models.endpoints.list` / `create` / `update` / `delete`, `models.text_models.list` / `create` / `update` / `delete` / `reset`, `models.image_models.list` / `create` / `update` / `delete` / `reset` (`modelsRoutes`) |
| File | user level `<data root>/v2/models.json` (JSONC, comments allowed, mode `0600`) |
| Settings | Registers no field; writes change the values of `default_model`, `default_image_model`, `default_migration_model` and `naming_model` |

`install` creates the `Models` instance, puts it on `app.models`, runs `await models.reload()` once and adds `modelsRoutes` to `app.routes`.

## Reading the catalog

The catalog file has the shape `{ "endpoints": [...], "text_models": [...], "image_models": [...] }`, and every row is a record object (`id` plus that group's fields). The file is the user layer: a row whose id is a factory id is an override, other ids are custom entries; the effective catalog is the factory entries overlaid with file rows by `id`, the file row wins for the same `id` (an override stays at the factory entry's position, custom entries come after the factory entries). When the file is missing the effective catalog is the factory entries.

- `Models.endpoints()`, `text_models()` and `image_models()` return the merged list; `Models.endpoint(id)` returns the resolved endpoint, and `Models.model(id)` returns `{ model, endpoint }`, or `undefined` when the model is missing, its endpoint is missing, or the endpoint's `base_url` is empty.
- Entries are normalised when read: a missing name, default parameters, request headers and capability bits take their defaults; unknown fields are warned about once and ignored, and invalid fields follow the rules listed on the [model catalog page](../../host/guide/settings.md). Catalog lists do not return a `custom` field.
- The file accepts comments (JSONC). When the file cannot be read, is not an object or has a syntax error, the error is logged, the catalog provides the factory entries only and the original file stays untouched; every catalog write then answers `config-unreadable` instead of overwriting the broken file.
- Writes go through a temporary file and a rename and leave the file with mode `0600`.

Model resolution is done by `resolveModel`, in the order: the `model_id` on the session row, the `model_id` of the agent definition, the `default_model` read in workspace scope; when all three are absent it answers `model-missing`, and so it does when the id is not in the catalog or its endpoint has no `base_url`. `modelById` resolves a given id and returns the model with its request parameters, and `familyNames()` returns the protocol family names currently supported.

## Writing the catalog

Every write procedure first builds the full document from the merged catalog, computes the new document, then updates `models.json` (a new row with a factory id becomes an override row, a row equal to the factory definition is removed, other ids become custom rows), reloads the catalog (`app.models.reload()`) and refreshes the model choice of running sessions (`app.sessions.refreshModels()`). Creating, updating and resetting return the written row (`{ endpoint }` / `{ textModel }` / `{ imageModel }`), while deleting returns `{ changed }`.

| Group | Procedure | Notes |
|---|---|---|
| Endpoints | `models.endpoints.list` | `{ endpoints }` |
| Endpoints | `models.endpoints.create` | Input `{ endpoint }`; `endpoint.id` is required and must not collide |
| Endpoints | `models.endpoints.update` | Input `{ endpoint_id, change }`; `change.id` may only equal `endpoint_id`; when a non-empty `api_key` is written and `default_model` is not set yet, the model marked `primary: true` on that endpoint becomes `default_model` |
| Endpoints | `models.endpoints.delete` | Input `{ endpoint_id }`, answers `{ changed }`; answers `endpoint-in-use` while text or image models still hang on that endpoint |
| Text models | `models.text_models.list` | `{ text_models }` |
| Text models | `models.text_models.create` / `update` / `delete` | Input `{ textModel }`, `{ text_model_id, change }` or `{ text_model_id }` (deleting answers `{ changed }`); every entry of `reasoning_levels` must be a level the kernel supports |
| Text models | `models.text_models.reset` | Input `{ text_model_id }`; removes that factory model's override row from the file, restoring its factory definition and answering `{ textModel }` |
| Image models | `models.image_models.list` | `{ image_models }` |
| Image models | `models.image_models.create` / `update` / `delete` / `reset` | Same inputs as the text model group (creation takes `{ imageModel }`, updates `{ image_model_id, change }`, deletion and reset `{ image_model_id }`; deletion answers `{ changed }` and the others `{ imageModel }`) |

When a text or image model is deleted, defaults that point at it move to the remaining entry on the same endpoint (`default_model`, `naming_model`, `default_image_model`), and `default_migration_model` falls back to the factory value when no replacement exists on that endpoint; workspace-level defaults are adjusted as well.

## Outgoing conversion

A request goes through two conversion layers before it is sent. The business conversion turns internal messages into a neutral request (`IRMessage`): each `asset` section is expanded through `assets` (a file section when that endpoint already has a `file_id`, otherwise an image section with a `data:` URL for images and a file section with a `data:` URL for other files; when the asset is missing or `declaration.input` lacks that kind of input, it becomes a short text note); a message whose `source.kind` is not `user` gets the provenance line `// this message was pushed automatically by <label> (<created_at>)` in front of its body (for an array body, a text section is inserted at the front). The dialect layer only maps neutral sections to the protocol fields of its own family, synchronously.

## Limits and error codes

| Error code | Condition |
|---|---|
| `config-unreadable` | Writing the catalog while `models.json` cannot be read, is not a JSON object or has a syntax error (the original file is not overwritten) |
| `endpoint-id-missing` / `model-id-missing` / `image-model-id-missing` | A new entry has no non-empty `id` |
| `endpoint-exists` / `model-exists` / `image-model-exists` | The `id` of a new entry is already in the catalog |
| `endpoint-id-immutable` / `model-id-immutable` / `image-model-id-immutable` | `change.id` differs from the current `id` |
| `endpoint-missing` / `model-missing` / `image-model-missing` | The `id` to update, delete or reset is not in the catalog |
| `endpoint-factory-managed` | Deleting a factory endpoint |
| `endpoint-in-use` | Deleting an endpoint that models still refer to |
| `model-on-catalog-endpoint` | Creating, updating or deleting a text model on a factory endpoint, and deleting a factory text model |
| `model-endpoint-missing` / `image-model-endpoint-missing` | No endpoint given, or the endpoint is not in the catalog |
| `model-reasoning-level-unknown` | `reasoning_levels` holds a level the kernel does not support |
| `model-not-in-catalog` / `image-model-not-in-catalog` | The `id` to reset is not a factory entry |
| `model-reset-endpoint-mismatch` | The model to reset sits on a different endpoint than its factory definition |
| `image-model-factory-managed` | Deleting an image model whose id is a factory id (still refused after the entry has been modified) |
| `model-family-unsupported` | Resolving a model whose `family` this version does not support |

## Relation to settings, sessions and agent definitions

- Defaults live in the settings: writing and resetting `default_model`, `default_image_model`, `default_migration_model` and `naming_model` goes through `app.settings`, see [Settings](../../host/guide/settings.md).
- Sessions call `resolveModel` when they are created, when the model is switched and when models are refreshed; the resolved `model_id` is stored on the session row, see [Context and models](../../host/guide/sessions.md).
- The `model_id` of an agent definition is the second resolution step, see [Agent definitions](../../host/guide/settings.md).
- The image model list is used by `generate_image`, read directly from `app.models.image_models()`.

## Uninstalling

The plugin has no `uninstall`: `app.unuse("models")` and `app.stop()` remove the `models.*` routes and the `app.models` field, while `models.json` and the factory entries stay as they are. Without the plugin there are no catalog write procedures; exported helpers such as `resolveModel` can still be called from your own code, but you have to supply their dependencies.

## Related pages

- [Plugins](index.md): the plugin interface and assembly order
- [Model catalog](../../host/guide/settings.md): fields, factory entries and resolution
- [Settings](../../host/guide/settings.md): the two files holding the defaults
- [Context and models](../../host/guide/sessions.md): model choice and thinking level of a session
- [SQLite store](sqlite-store.md): the database holding runtime data (the model catalog is not in it)
