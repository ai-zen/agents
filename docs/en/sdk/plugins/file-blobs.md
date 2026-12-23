# File blobs (file-blobs)

The `file-blobs` plugin provides `app.blobs`: attachments and other binary content are kept as one file per content digest under `<data root>/v2/assets/`. It is preinstalled on `App`; for an in-memory implementation in tests, see [Memory blobs](memory-blobs.md).

## What it provides

| Item | Content |
|---|---|
| Exports | `FileBlobsPlugin`, `FileBlobs` (package root) |
| Plugin id | `file-blobs` |
| Service field | `app.blobs` (`Blobs`: `has` / `get` / `put` / `delete` / `pathOf`) |
| Storage | `<data root>/v2/assets/<id>`, one file per id |
| Routes, settings | none |

`install` mounts `new FileBlobs(app.paths.blobDir)`.

## Use and configuration

- Preinstalled: `builtinPlugins()` includes `new FileBlobsPlugin()`, so `App` registers it on construction and installs it on `app.start()`.
- No `requires` or `needs`. The asset plugin stores and loads asset bytes through `app.blobs`, naming them by the SHA-256 digest of the content; the asset row keeps the same digest.
- The `id` is a content digest, not a path: `pathOf(id)` accepts only ids matching `^[A-Za-z0-9_-]+$` and throws `cannot read the bytes of "<id>": this key is a content digest, not a path` otherwise. `has`, `get`, `put` and `delete` all go through that check, so the service cannot be used to reach files outside `assets/`.
- `put(id, bytes)` creates `assets/` when needed and overwrites an existing file; `get(id)` returns `undefined` for a missing file, `has(id)` returns `false`, and `delete(id)` does not complain about a file that is not there.
- To use the in-memory implementation, exclude this plugin with `without: ["file-blobs"]` and then `app.use(new MemoryBlobsPlugin())`. With no plugin providing `blobs`, calls that read or write asset bytes fail because `app.blobs` is `undefined`.

## Uninstalling

The plugin has no `uninstall`: `app.stop()` and `app.unuse("file-blobs")` only remove the `app.blobs` field and leave the files in `assets/` untouched. Byte files are referenced by asset rows; deleting a session also removes the assets that no session references any more, together with their byte files (`session.delete`). To wipe the stored bytes, remove the directory yourself once the host has stopped.

## Related pages

- [Plugins](index.md): the plugin interface and assembly order
- [Memory blobs](memory-blobs.md): the in-memory replacement
- [SQLite store](sqlite-store.md): the database that holds asset rows and digests
- [Runtime environment](../../host/reference.md): the data root and `assets/`
- [SDK](../reference.md): `AppDeps` and `without`
