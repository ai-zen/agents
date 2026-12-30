# Memory store (memory-store)

The `memory-store` plugin replaces `app.store` with an implementation that lives entirely in memory: it reads and writes no disk, so the data is gone when the process exits. It is meant for tests and temporary embeds; keep the preinstalled [SQLite store](sqlite-store.md) for regular use.

## What it provides

| Item | Content |
|---|---|
| Exports | `MemoryStorePlugin`, `MemoryStore` (package root) |
| Plugin id | `memory-store` |
| Service field | `app.store` (`Store`) |
| Data files, routes, settings | none |

`install` mounts `new MemoryStore()`; passing an instance to the constructor (`new MemoryStorePlugin(store)`) uses that instance instead.

## Use and configuration

The plugin is not part of `builtinPlugins()` and `agents-host` does not assemble it. To replace the preinstalled `sqlite-store`, exclude it with `AppDeps.without` first and then register this plugin:

```ts
import { App, MemoryBlobsPlugin, MemoryStorePlugin, pathsFor } from "@ai-zen/agents-sdk";

const app = new App({
  paths: pathsFor("./demo-data"),
  without: ["sqlite-store", "file-blobs"],
});
app.use(new MemoryStorePlugin());
app.use(new MemoryBlobsPlugin());
```

- No `requires` or `needs`; it satisfies plugins that declare `needs: ["store"]`.
- Registration order does not matter: a plugin that is still missing a service is set aside and retried after the others install, see [Plugins](index.md).
- When only the store is being replaced, `without: ["sqlite-store"]` is enough and the blob store can stay on disk ([File blobs](file-blobs.md)).

## Differences from the SQLite store

- Records are kept in process memory: workspaces, sessions, session tools, messages, the inbox, notices, schedules, assets and their file mapping, credentials. The model catalog is not part of the store; it lives in `models.json`. They are empty after a restart.
- `archivedDatabase` is always `undefined`: nothing is archived and no `database-archived` notice is pushed.
- Every sub-store method, `batch(work)` and `close()` is async, matching the `Store` interface (every method returns a `Promise`).
- `batch(work)` runs and awaits the async callback directly: no transaction is opened, and records already written stay when the callback throws.
- `close()` clears all of the records above instead of closing a file handle.
- Full-text search compares strings in memory: `search.messages` follows the same matching rules as the SQLite store (keywords of 3 characters or more match case-insensitively, shorter ones fold ASCII case only), and `search.sessions` matches session names ASCII-case-insensitively; the `session_ids` range of `within` and the window semantics of `SessionMessagesStore.window` also match the SQLite store.
- When another workspace already owns the same working directory, `workspaces.put` throws `a workspace row already exists for this directory: <cwd>`; updating the same id is not affected.

## Uninstalling

The plugin has no `uninstall`: `app.unuse("memory-store")` and `app.stop()` only remove the `app.store` field and do not call `close()`, so the records stay in that instance until the process exits or the instance is released.

## Related pages

- [Plugins](index.md): the plugin interface and assembly order
- [SQLite store](sqlite-store.md): the preinstalled persistent store
- [Memory blobs](memory-blobs.md): the matching in-memory byte store
- [SDK](../reference.md): embedding the host and using `without`
