# User tools (user-tools)

`UserToolsPlugin` registers the source `user-tools` and loads `.js` / `.mjs` files on disk as individual tools, from `<project>/.agents/tools/` and `<data root>/v2/tools/`. Install the plugin when a project or a data root should add tools of its own without changing how the host is assembled.

## What it provides

| Item | Value |
|---|---|
| Export | `UserToolsPlugin` |
| Plugin id | `user-tools` |
| Source id | `user-tools` |
| Candidate dimension | `tools`; the name comes from what each file exports |
| Routes, settings, events, services | None |
| `requires` / `needs` | None; `install` only calls `app.sources.register(userToolSource(app))` |

## Directories and lookup order

1. `<project>/.agents/tools`
2. `<data root>/v2/tools` (the `tools` directory under `paths.generationDir`)

- Only `.js` and `.mjs` files are read; inside a directory, files are handled in file-name order.
- When a file name without its extension has already appeared in a nearer directory, the same name in a farther directory is not read at all, even if the nearer one failed to load.
- Scan results are cached per working directory and re-read after `forget(cwd)` (see [Refreshing](../../host/guide/capabilities.md)).

## Export shapes

The default export is preferred; otherwise the module itself is considered, and one further `default` inside it. The recognised shapes are:

- A tool object: a non-empty string `name`, a string `description`, an object `parameters`, and a function `call`.
- `{ function, exec }`: `function` carries a non-empty `name` and an object `parameters` (`description` falls back to an empty string), and `exec` serves as the tool callback.
- `{ function, callback }`: the same, with `callback` as the tool callback.

An export that matches none of these is logged as `[usertools] {path} — Unrecognized tool format` and the file is skipped; an empty object export is skipped without a log line. For a file example see [Tools](../../host/guide/capabilities.md).

## Loading behaviour

- A file whose source contains no `export` is never evaluated: it is logged as ``[usertools] <path> — no `export` in source — not a tool module, skipped without evaluating`` and skipped.
- Files are imported as ESM with a `?t=<timestamp>` query parameter; the default timeout is 5000 ms, and a timeout reports `Importing the user tool module timed out after {timeoutMs}ms`.
- While loading, `process.exit` and `process.abort` are intercepted (throwing `UserToolExitError`), and `console.log`, `console.info` and `console.debug` are redirected to stderr.
- A failed or timed-out load is logged as `[usertools] {path} — failed to load — {why}` and that file is skipped without affecting the others.
- A tool name already taken by an earlier file is logged as `[usertools] {path} — tool name "{name}" is already exported by {taken}; skipped` and the later file is skipped.

## Usage and configuration

```ts
app.use(new UserToolsPlugin());
```

- Optional plugin, assembled by `agents-host`; register it before `app.start()`.
- After adding or changing a tool file, make the new list take effect with `workspace.reload` or the automatic refresh driven by the `autoRefreshTools` setting (see [Refreshing](../../host/guide/capabilities.md)).
- These tools require no domain and no model input; they are governed only by `permissions.tools` in the agent definition, and excluded tools stay out of the model's capability list.

## Relations to other modules

- [Tools](../../host/guide/capabilities.md): the file example and usage overview for user tools.
- [User plugins](user-plugins.md): plugin directories and `plugin.json` on disk, a different mechanism from the tool files on this page.
- [Capabilities overview and permissions](../../host/guide/capabilities.md): which source wins for a duplicate name and how permissions are applied.

## Related links

- [Plugins](index.md)
- [Built-in tools](builtin-tools.md)
- [Skills](skills.md)
