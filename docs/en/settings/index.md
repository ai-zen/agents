# Settings

Configuration falls into two kinds, which are stored and changed in different ways:

- **Settings**: a number of scalar fields written in two JSONC files (one user-level, one project-level);
- **Model catalog** (endpoints, text models, image models): database entities with an id that can be created, changed and deleted, with the factory entries provided by code.

Agent definitions are stored in `agents/<id>.json`; see [Agent definitions](agents.md). MCP configuration is stored in `mcp.json`; see [MCP](../capabilities/mcp.md).

## The two JSONC layers

| Layer | File | `layer` in `settings.get` |
|---|---|---|
| Project-level | `<project>/.ai-zen/settings.json` | `workspace` |
| User-level | `<data root>/v2/settings.json` | `user` |
| Factory default | `default` in code | `default` |

Values are read in the order **project > user > factory**: when the project layer sets a field, that value is used; otherwise the user layer, and finally the factory value. Both files are JSONC, so comments are allowed. When a file cannot be read, is not an object, or contains a syntax error (with a line and column reported), that layer provides no field at all and the reason is reported once; while a layer is in that state, writing to it is refused (`config-unreadable`) and the file is not overwritten. Keys that are not recognised are reported with the key name and ignored when reading.

## Settings fields

The kernel and the plugins register the following fields (`settings.get` lists `key` / `type` / `values` or `choices` / `range` / `default` / `label` / `value` / `layer` for each; `label` is translated by the host into the current language, so the client receives the text in that language):

| Key | Type | Values / reference | Factory | Effect |
|---|---|---|---|---|
| `language` | string | `en`, `zh` | `en` | Language of host output (notices, errors, hints) |
| `autoTitle` | boolean | — | `true` | Whether a new session is named automatically after its first reply |
| `maxToolOutput` | number | `min: 1` | `32768` | Maximum number of characters of a single tool call output that is given to the model |
| `abortedMessageStrategy` | string | `keep`, `drop` | `keep` | Whether content the model has already produced is kept when a request is interrupted |
| `abortedToolRoundStrategy` | string | `fill`, `drop` | `fill` | How a group of tool calls is handled on interruption |
| `defaultAgent` | string | references `agents` | `default` | Agent definition used when none is specified |
| `defaultModel` | string | references `models`, may be empty | `null` | Model used when neither the session nor the agent definition names one |
| `defaultMigrationModel` | string | references `models` | `deepseek-flash` | Model used for migration |
| `defaultImageModel` | string | references `imageModels` | `cogview-4` | Image model used when none is specified |
| `namingModel` | string | references `models`, may be empty | `null` | Model used for automatic naming (empty means the model of the session itself) |
| `viewMode` | string | `detailed`, `brief` | `detailed` | Display level of terminal replies (detailed / brief) |
| `autoRefreshTools` | string | `inner-loop-start`, `outer-loop-start`, `off` | `inner-loop-start` | When tools, skills or MCP servers added to the directory become visible to the model (registered by the `auto-refresh` plugin) |

Fields with `choices` are **references**: the id written must exist in the catalog, otherwise `default-agent-missing` / `default-model-missing` / `default-image-model-missing` is returned. Writing the value `null` means "restore the default", that is, the field is removed from the file rather than written as `null`.

## Reading and writing settings

```
settings.get { workspaceId? }  →  { settings: [ …one row per field… ] }
settings.set { key, value, layer?, workspaceId? }  →  { settings: […] }
```

- `settings.set` writes to the user layer by default; writing to the project layer requires `layer: "workspace"` together with a `workspaceId` (a missing `workspaceId` answers `input-invalid`).
- `value: null` clears the field from that layer, so the value of the next layer or the default applies.
- Before writing, the value is checked against the field type, its value list and its `range`; a value that does not fit answers `input-invalid` and states what the field requires.
- `settings.set` changes scalar fields only; the model catalog is not changed through that procedure (see [Model catalog](models.md)). When a model is deleted from the catalog, default references are adjusted automatically.

## Credentials

There are two kinds of key, stored in different places:

| Key | Storage | Use |
|---|---|---|
| Access token (used by clients connecting to the host) | The `credentials` table in the database, keeping only a SHA-256 digest; the plaintext for this machine is in `<data root>/v2/run/token` | `agents-host token create / list / revoke`; clients carry the `token` when connecting |
| Endpoint key | The `apiKey` of that endpoint record | Used by the host when it sends a request |

Access token operations are described under [Runtime environment](../host/runtime.md). Neither kind of key is stored in `settings.json`.
