# User plugins (user-plugins)

`UserPluginsPlugin` (id `user-plugins`) owns the user plugins of a data root: it scans `<data root>/v2/plugins/`, reads the `plugin.json` of every directory, imports the entry modules and installs them in dependency order, and it provides `app.userPlugins` together with `userPlugins.list` / `userPlugins.setEnabled` / `userPlugins.reload`. Install it when plugins on disk should extend the host; the plugin interface and the built-in plugin list are described under [Plugins](index.md), and translations of plugin text under [Plugin text](i18n.md).

## What it provides

| Item | Value |
|---|---|
| Exports | `UserPluginsPlugin`, `UserPlugins` |
| Plugin id | `user-plugins` |
| Service | `app.userPlugins` (`UserPlugins`): `listing`, `setEnabled`, `reload`, `unload` |
| Procedures | `userPlugins.list` (query), `userPlugins.setEnabled` (mutation), `userPlugins.reload` (mutation); `setEnabled` returns the updated row as `{ plugin }`, and `reload` returns the fresh listing |
| Scanned directory | `<data root>/v2/plugins/` (`paths.pluginsDir`) |
| State file | `<data root>/v2/plugins.json` (`paths.pluginsFile`) |
| Settings, notices, events, pipeline | None |
| `requires` / `needs` | None |

`install` mounts the service and the procedures, then scans the directory and installs the user plugins right away. `uninstall` uninstalls every user plugin it loaded, so `app.unuse("user-plugins")` takes them down as well. `agents-host` registers this plugin last: a user plugin on disk may `requires` the plugins before it, and those have to be in place when it is installed.

Without the plugin nothing is scanned: `app.userPlugins` is `undefined`, the `userPlugins.*` procedures are not in `app.routes`, and `plugins.json` is neither read nor written.

## Layout and `plugin.json`

Each plugin occupies one directory under `<data root>/v2/plugins/<id>/`:

```
<data root>/v2/plugins/greeting/
├── plugin.json
└── index.mjs
```

`plugin.json`:

```json
{ "entry": "index.mjs", "requires": ["settings"] }
```

- `entry` is required: a relative path that, once resolved, still lies inside the plugin directory (an absolute path or one that leaves the directory is not accepted).
- `requires` is optional and defaults to `[]`; its entries are **ids of installed plugins** (factory plugins such as `trpc` or `settings` may be named).
- `id` may be given, but when it is, it must match the directory name.
- The default export of the entry is either a function (`install(app)`, synchronous or asynchronous) or an object with an `install` method (and an optional `uninstall`). Entries are imported as ESM with a fresh query parameter on every reload, so module-level state is initialised again each time.
- Only subdirectories count as candidates; files placed directly in the plugins directory do not. A missing directory counts as no plugins and is not created.

## Loading behaviour

- Candidates are processed in the order of their directory names (the plugin ids). A directory whose manifest is unusable (no `plugin.json`, not valid JSON, a bad `entry` or `requires`, an `id` that differs from the directory name) gets a failure reason of its own, and the other plugins are installed as usual.
- Dependencies come from `requires`: only an installed plugin (factory plugins included) satisfies one. A plugin that still has a gap after a round of installs is recorded as `failed` and its `reason` names the missing plugin ids.
- A directory named like a factory plugin does not replace it; that row is recorded as `failed` (`id-is-factory`).
- A failed install (the entry cannot be loaded, its default export is not an `install` function or object, `install` throws, a dependency is missing) affects that plugin only: every service field, route, settings key, pipeline and notice it mounted is rolled back, and the other user plugins and the host start as usual. Each failure logs one line, and the `reason` in `userPlugins.list` carries the same sentence.
- Rows for factory plugins and user plugins both appear in `userPlugins.list`; factory rows have `origin` `factory` and cannot be disabled.

## State

State is recorded in `<data root>/v2/plugins.json` (which ids are disabled) as `{ "disabled": ["id", …] }`. Ids the host does not recognise are kept as they are. Each plugin has one row:

| Field | Values |
|---|---|
| `id` | The plugin id |
| `origin` | `factory` / `user` |
| `enabled` | The enabled state you asked for (factory rows are always `true`) |
| `state` | `installed` / `disabled` / `failed` |
| `reason` | Why the plugin failed, present on failure (absent while the state file is broken), for example `manifest-missing`, `manifest-id-mismatch`, `manifest-entry-outside`, `entry-unloadable`, `entry-not-install`, `id-is-factory`, `install-threw` or `requires-missing`, turned into readable sentences |

When `plugins.json` cannot be read, is not valid JSON or does not have the shape `{ "disabled": ["id", …] }`, no user plugin is installed (its `state` is `failed` and `enabled` is `false`), the top-level `stateError` of `userPlugins.list` states why, and one log line reads `No user plugin was installed: {why}`. Writing the enabled state in that situation answers `config-unreadable` and writes nothing.

## Management procedures

Management uses the following procedures (provided by `UserPluginsPlugin`), and each takes effect on the running app immediately:

| Procedure | Effect |
|---|---|
| `userPlugins.list` | Returns every row: `{ plugins: [...], stateError? }` |
| `userPlugins.setEnabled { plugin_id, enabled }` | Disabling uninstalls the plugin and records it in `plugins.json`; enabling writes the state file and then reads and installs the plugin from disk. Returns the updated record of that plugin as `{ plugin }` |
| `userPlugins.reload` | Uninstalls every installed user plugin, then scans the directory, reads the files again and installs them. Returns the fresh listing |

Errors and edge cases of `userPlugins.setEnabled`:

| Situation | Result |
|---|---|
| `plugin_id` is a factory plugin | `plugin-not-toggleable` (`Cannot disable factory plugin "{id}": factory plugins ship with the product and cannot be disabled`), and the state file is not written |
| No user plugin with that `plugin_id` in this layer | `plugin-missing` (`This layer has no user plugin with id "{id}"`) |
| `plugins.json` is already broken | `config-unreadable`, nothing is written |
| The plugin being disabled is required by another plugin | The uninstall is rejected (`plugin-in-use`), the state file is unchanged, and the other plugins are unaffected |
| The plugin being enabled has unmet dependencies, an unusable entry, or its `install` throws | No error is raised: the row stays at `state: "failed"` and `reason` states why |

- After a plugin is disabled, its service field, routes, settings keys and pipelines are gone at once and the host keeps running. The values it wrote stay in `settings.json`, are warned about once as unknown keys after a restart, and can be read again once the plugin is enabled.
- `userPlugins.reload` imports the modules again, so edited files take effect without restarting the host. Uninstalling runs in reverse install order (dependents first) and installing runs in dependency order, so a chain of dependent plugins all reload.

## A minimal plugin

**As a user plugin on disk**: write the `install` from the [minimal plugin example](index.md) as the default export and add a `plugin.json`:

```js
// <data root>/v2/plugins/hello/index.mjs
export default {
  install(app) {
    app.pipeline("unknownTool", async (ctx, next) => {
      if (ctx.tool_call.function?.name === "hello") return "Tool \"hello\" does not exist.";
      return await next();
    });
  },
  uninstall(app) {
    // Undo anything install put on app; routes, sources, settings keys and pipelines are removed automatically
  },
};
```

```json
{ "entry": "index.mjs", "requires": [] }
```

After placing it in `<data root>/v2/plugins/hello/`, call `userPlugins.reload` (or restart the host, provided `UserPluginsPlugin` is installed) to install it; `userPlugins.list` then shows a row `{ id: "hello", origin: "user", state: "installed" }`. Entries on disk are imported as ESM without being transpiled; to use type annotations in a plugin, compile it to `.mjs` first.

## Relations to other modules

- [Plugins](index.md): the `Plugin` interface, the rules of assembly and rollback, and the built-in plugin list.
- [Plugin text](i18n.md): text a user plugin adds can be registered with `app.translator.register` in `install` and is withdrawn automatically on uninstall.
- [Runtime](../../host/reference.md): where `plugins/` and `plugins.json` live under the data root.
- [Outward service (trpc)](trpc.md): the `userPlugins.*` procedures and the procedures a user plugin adds are exposed by that plugin, and routes of a plugin installed at runtime take effect on the next connection.

## Related links

- [Plugins](index.md)
- [Plugin text](i18n.md)
- [Outward service (trpc)](trpc.md)
- [Runtime](../../host/reference.md)
