# Memory blobs (memory-blobs)

The `memory-blobs` plugin replaces `app.blobs` with an in-memory implementation: byte content stays inside the process and is not written to `<data root>/v2/assets/`. It is meant for tests and temporary embeds; keep the preinstalled [File blobs](file-blobs.md) for regular use.

## What it provides

| Item | Content |
|---|---|
| Exports | `MemoryBlobsPlugin`, `MemoryBlobs` (package root) |
| Plugin id | `memory-blobs` |
| Service field | `app.blobs` (`Blobs`: `has` / `get` / `put` / `delete` / `pathOf`) |
| Data files, routes, settings | none |

`install` mounts `new MemoryBlobs()`; passing an instance to the constructor (`new MemoryBlobsPlugin(blobs)`) uses that instance instead.

## Use and configuration

The plugin is not part of `builtinPlugins()` and `agents-host` does not assemble it. To replace the preinstalled `file-blobs`, exclude it with `AppDeps.without` first and then register this plugin; [Memory store](memory-store.md) shows the example.

- No `requires` or `needs`, and no storage is required, so it also suits scenarios that need no persistence at all.
- `has`, `get`, `put` and `delete` work directly on a map in memory; `put(id, bytes)` keeps a reference to the bytes passed in rather than copying them, and `delete(id)` does not complain about an id that is not stored.
- `pathOf(id)` always returns `undefined`: the bytes have no path on disk, so callers that need a file path cannot use it.
- Unlike `FileBlobs`, the `id` is not checked against the digest format and any string can be used as a key.

## Uninstalling

The plugin has no `uninstall`: `app.unuse("memory-blobs")` and `app.stop()` only remove the `app.blobs` field, and the stored bytes stay in that instance until the process exits or the instance is released.

## Related pages

- [Plugins](index.md): the plugin interface and assembly order
- [File blobs](file-blobs.md): the preinstalled on-disk blob store
- [Memory store](memory-store.md): the matching in-memory database store
- [SDK](../sdk/index.md): embedding the host and using `without`
