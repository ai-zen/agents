# Built-in tools (builtin-tools)

`BuiltinToolsPlugin` registers the source `builtin-tools` and offers the built-in file, command and image tools for a workspace. Whether a tool enters the model's capability list is decided during assembly by the domain it requires, the model's input capabilities and `permissions.tools` in the agent definition; the rules are in [Capabilities overview and permissions](../../host/guide/capabilities.md). Install the plugin when a host needs file access and command execution.

## What it provides

| Item | Value |
|---|---|
| Export | `BuiltinToolsPlugin`; `builtinSource` is also exported from the package root |
| Plugin id | `builtin-tools` |
| Source id | `builtin-tools` |
| Candidate dimension | `tools`, named by the tool name with no prefix |
| Routes, settings, events, services | None |
| `requires` / `needs` | None; `install` only calls `app.sources.register(builtinSource(app))` |

## Tools

| Tool | Purpose | Required domain or model input |
|---|---|---|
| `cwd` | Returns the working directory of the session | — |
| `read` | Reads a file, or a line and column range of it | — |
| `inspect_file` | Reports only the file's structure: line count, character count, the longest line's column count and line index, average column count, and line endings (LF / CRLF / mixed) | — |
| `write` | Writes a file, creating missing parent directories | — |
| `exec` | Runs a command in the session's working directory and returns its output and exit code | — |
| `batch_edit` | Applies several text replacements in one call, each against the content produced by the previous one | — |
| `edit` | Replaces one exact match; replaces every match when `is_replace_all` is true | — |
| `spawn` | Starts a command and returns its pid immediately without waiting for it | — |
| `view_image` | Stores a local image as an asset and sends it to the model as image content | `assets` domain; the model must accept `image` input |
| `generate_image` | Generates an image from a text description and returns it as an asset | `assets` domain with an image model in the catalog |

`view_image` and `generate_image` declare their required domain and model conditions in the candidate metadata of `BuiltinSource` (`view_image` carries `requires: "assets"` and `requiresModelInput: "image"`, `generate_image` carries `requires: "assets"` and `requiresImageModels: true`), rather than on the tool classes. `generate_image` additionally requires an image model in the catalog (`app.models.image_models()` not empty). A missing domain is recorded as `missing-domain`, no image model as `image-models-missing`, and a model without image input as `model-input`. For a usage overview of each tool see [Tools](../../host/guide/capabilities.md).

## Parameters and results

- Shared behaviour: arguments that are not an object answer `The arguments must be a JSON object, got ...`; relative paths resolve against `ctx.cwd` and absolute paths are used as given; file-operation errors come back as error message text through `describe` rather than being thrown.
- `cwd`: no parameters; returns `ctx.cwd`.
- `read`: `path`, `range` (`[startLine, startCol, endLine, endCol]`, 0-based, `-1` means the last position, `null` reads the whole file). A missing `path` answers `read expects "path" to be a string`. Without a range, a file over 300 KiB is refused with a message that states its byte size, and nothing is read or truncated. When the result exceeds `max_tool_output`, the answer is `Output too large: this read returned ...; not written to disk.` together with the line and character counts and a hint to read in chunks with `range`.
- `inspect_file`: `path`, `with_col_count_map`. The file is scanned as a stream with no size limit. When `with_col_count_map` is true the result carries `colCountMap`; if the whole payload exceeds `max_tool_output`, only the overview is returned, with `colCountMapOmitted: true` and a `warning`. The result is always JSON.
- `write`: `path`, `content`; answers `success` on success.
- `exec`: `command`, `timeout` (required, a positive number of milliseconds). A non-positive `timeout` answers `exec expects "timeout" to be a positive number of milliseconds, got ...`; a value above `MAX_EXEC_TIMEOUT_MS` (10000) answers `exec timeout must be at most 10000 ms (got ...): run longer commands with async_exec instead`. The result is serialized by `commandOutputContent` as JSON with `stdout`, `stderr`, `exitCode`, `killed` and `terminated` (`timeout` or `aborted`). When stdout plus stderr exceeds `max_tool_output`, both are written under the temporary directory at `ai-zen/tool-output/<tool>-<stamp>-<rand>/` (`stdout.log`, `stderr.log`) and the answer becomes JSON with `outputTooLarge`, `warning`, `files` and head/tail previews.
- `batch_edit`: `path`, `replacements` (each with `old_text`, `new_text`, `is_replace_all`). Each replacement applies to the content left by the previous one. When all of them land, the file is written and the answer is `{"result":"success","replacedCount":<n>}`; when one does not match, has an empty `old_text` or has a wrong type, the remaining replacements are still written and the answer is `{"result":"partial","replacedCount":<n>,"failed":[...]}`, where each failed entry carries `old_text`, `new_text` and `reason`.
- `edit`: `path`, `old_text`, `new_text`, `is_replace_all`; answers `{"result":...,"matchCount":...,"replacedCount":...}`. An empty `old_text` answers `{"result":"old_text must not be empty","matchCount":0,"replacedCount":0}`; no exact match answers `{"result":"No exact match found for the text to replace","matchCount":0}`; several matches with `is_replace_all` not true replace only the first one and put `Warning: replace-all is off (is_replace_all=false), ...` in `result`.
- `spawn`: `command`, `cwd` (`null` means the current working directory), `detached`. On success the answer is `{"started":true,"pid":<pid>,"message":"Process started (PID: ...)","note":"..."}`; a start failure answers `{"started":false,"pid":null,"message":"Failed to start: ..."}`. Standard input and output are ignored (`stdio: "ignore"`), so redirect output inside the command when it is needed.
- `view_image`: `path_or_url`. The extension determines the MIME type of `.png`, `.jpg`, `.jpeg`, `.gif` and `.webp`; the bytes are stored through `app.assets.put` and returned as an image content block. A `file://` address or an `http(s)` address pointing at this machine answers `Local URLs are not supported ...`; any other remote address answers `Remote image URLs are not supported yet: ...`; an unsupported extension answers `Unsupported image format "<ext>". Supported formats: JPEG, PNG, GIF, WebP`.
- `generate_image`: `prompt`, `model`, `size`, `quality`. The model is `model`, or the `default_image_model` setting when omitted; `size` and `quality` fall back to that image model's `default_size` and `default_quality`. The request is posted to `<endpoint.base_url>/images/generations`, and every image in the response is stored as an asset from `b64_json` or from `url` (downloaded) and returned as an image content block. With no image model configured the answer is `generate_image: no image model is configured ...`; an unknown model id answers `generate_image: image model "<id>" does not exist. Available image models: ...`; an endpoint without an API key answers `generate_image: the API key of endpoint "<name>" is not set`.

## Usage and configuration

```ts
app.use(new BuiltinToolsPlugin());
```

- Optional plugin, assembled by `agents-host`. Without it, none of the tools above appear.
- At call time the tools read `app.settings.scoped({ cwd }).max_tool_output`, and `generate_image` also reads `app.models`. Those services come from the preinstalled plugins; if the corresponding plugin is excluded through `AppDeps.without`, the affected tools cannot work during assembly or when called.
- The permission dimension is `permissions.tools`. Tools excluded by permissions stay out of the model's capability list, and the reason shows up in the assembly report and in `host.diagnostics`.
- Command execution uses `/bin/sh -c` on platforms other than Windows and `powershell.exe -NoProfile -NonInteractive -Command` on Windows. The in-memory output cap is 16 MiB; beyond it the process is terminated and the tail of its output is lost.

## Relations to other modules

- [Tools](../../host/guide/capabilities.md): usage overview of these tools and of user tools.
- [Background tasks](async-tasks.md): `exec` caps `timeout` at 10000 ms; use `async_exec` for longer commands, which reuses this plugin's command runner and output guard.
- [User tools](user-tools.md): `.js` / `.mjs` tool files on disk.
- [Capabilities overview and permissions](../../host/guide/capabilities.md): assembly order, permissions and rejection reasons.

## Related links

- [Plugins](index.md)
- [SDK](../reference.md)
