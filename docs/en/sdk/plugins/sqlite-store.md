# SQLite store (sqlite-store)

The `sqlite-store` plugin gives the host its SQLite-backed store: workspaces, sessions, messages, assets, notices, schedules and credentials live in `<data root>/v2/ai-zen.db` (the model catalog lives in `<data root>/v2/models.json`). It is preinstalled on `App`, so anyone running `agents-host` needs no configuration for it; for tests or embedded use that want an in-memory implementation, see [Memory store](memory-store.md).

## What it provides

| Item | Content |
|---|---|
| Exports | `SqliteStorePlugin`, `SqliteStore` (package root) |
| Plugin id | `sqlite-store` |
| Service field | `app.store` (`Store`) |
| Data file | `<data root>/v2/ai-zen.db`; in WAL mode the sibling files `ai-zen.db-wal` and `ai-zen.db-shm` appear as well |
| Opening log | `<data root>/v2/logs/store.log`, with one appended line per opening and version-handling record |
| Execution | A dedicated `worker_threads` worker; no synchronous SQLite call runs on the main thread |
| Routes, settings | none |

`install` is async: it calls `await SqliteStore.open(app.paths.databaseFile, app.log, app.translator.t)` to open the database and mount it on `app.store` (opening, migration and archival happen inside the worker, and `archivedDatabase` is filled by the time `open` resolves); passing an instance to the constructor (`new SqliteStorePlugin(store)`) uses that instance instead. The `SqliteStore` constructor is private; open a database through the static `SqliteStore.open(file, log?, t?)`.

Every method of the `Store` interface returns a `Promise`, including the reads and writes of each sub-store, `batch(work)` and `close()`. `SqliteStore` sends each operation to the worker in order and waits for the reply on the main thread. `DatabaseSync` appears only inside the worker; the main thread keeps an async facade. A packaged host ships a `worker.js` next to its entry script (`agents-host` produces `dist/worker.js`; desktop copies it beside `host.mjs`), which is where `new URL("./worker.js", import.meta.url)` finds the worker.

`Store` holds the records that the domain plugins read and write through its sub-stores: workspaces, sessions, session tools, session messages, the session inbox, notices, schedules, assets and their file mapping, access-token credentials. The model catalog is not in the database; the `models` plugin reads and writes `models.json`. Session messages also get an FTS5 full-text index (`trigram` tokenizer) that backs `search.messages` (its `within` supports `session_id`, `session_ids` and `workspace_id`). `SessionMessagesStore.window` reads one message with its surrounding context by `seq` range, backing `read_session_content`.

`batch(work)` wraps an async callback in a single transaction and does not nest: nesting throws `batch does not nest: an inner rollback would also undo the outer transaction`. The facade serialises every store operation behind one mutex: a batch holds the lock, sends `batch.begin` first, and marks "this async context is inside a batch" with `AsyncLocalStorage` — store calls inside the callback go straight to the worker (without contending for the lock), while calls outside the batch wait at the tail of the lock queue in order. When the callback resolves the facade sends `batch.commit`; when it throws it sends `batch.rollback` and rethrows the original error.

## Use and configuration

- Preinstalled: `builtinPlugins()` includes `new SqliteStorePlugin()`, so `App` registers it on construction and installs it on `app.start()`; `agents-host` runs this instance.
- No `requires` or `needs`. A plugin that declares `needs: ["store"]` requires the storage service to be present first.
- To replace it with the in-memory implementation, exclude this plugin with `AppDeps.without` and then `app.use(new MemoryStorePlugin())`. With no plugin providing `store` at all, `app.start()` fails on the missing service. See [Memory store](memory-store.md) for an example.
- The database path comes from `paths.databaseFile`; `resolveDataRoot()` picks the data root in the order `AI_ZEN_DIR` → `~/.ai-zen` and `pathsFor(dir)` builds the paths below it, see [Runtime environment](../../host/reference.md).

## Version handling when opening

Opening the database checks two versions in order and appends the outcome to `logs/store.log`:

| Check | Location | Current | When it differs |
|---|---|---|---|
| Data format version | `PRAGMA user_version` | `2` (`DATA_GENERATION`) | Anything other than `0` or `2`: opening is refused, nothing is archived or rebuilt, and `install` throws |
| Schema version | `schema_version` in the `meta` table | `11` | Unreadable: opening is refused and the file is left as it is; version `7`, `8`, `9` or `10` is migrated in place to `11`; any other version: the old database is archived and a new empty one is created |

- A file that does not exist or is 0 bytes is created with the current schema, including `PRAGMA user_version` and `meta.schema_version`.
- While the migration runs, a marker file `ai-zen.db.migrating` (holding `{ pid, from, to }`) sits next to the database and is removed when the migration ends; `ensureHost` reads it to report the `migrating` stage and to extend its wait for as long as the migration runs (see the [reference](../reference.md)).
- A version `7`, `8`, `9` or `10` database is migrated in place, inside a transaction: `7 → 8` rebuilds the tables with snake_case columns and payload keys (including `assetId` / `mimeType` in message content sections); `8 → 9` folds the boolean `ext.handoff.auto_handoff` of session rows into the three modes `off` / `on` / `smart`: sessions still carrying the old defaults become `smart`, values changed after creation map to `on` / `off`, and archive sessions become `off`; `9 → 10` creates the `schedules` table and the `schedules_next_run` index without touching old tables; `10 → 11` creates the query indexes for sessions, messages and the inbox (`sessions_workspace`, `session_messages_session_seq`, `session_inbox_session_seq`) without touching data. A failed migration rolls back, after which the next rule applies.
- A schema version that is neither the current one nor migratable renames the old database together with `-wal` / `-shm` to `ai-zen.db.bak-<timestamp>` (appending `-1`, `-2` on name clashes) and creates an empty database; the old history is not migrated. `SqliteStore.archivedDatabase` records `{ file, archived }`, `app.start()` pushes a `database-archived` warning notice when the `notice` plugin is installed, and a `log.warn` line is written as well.
- Opening runs `PRAGMA foreign_keys = ON`, `PRAGMA journal_mode = WAL` and `PRAGMA synchronous = NORMAL` (writes commit to the WAL without an fsync on every transaction).
- Query indexes: `sessions(workspace_id)`, `session_messages(session_id, seq)`, `session_inbox(session_id, seq)`, `schedules(next_run_at)`, `notices(created_at, id)` / `notices(session_id, created_at, id)`, `workspaces(cwd)`, `assets(sha256)` and `credentials(digest)`.

Messages when opening is refused:

- Different data format version: `The database in "{file}" is not this version's: its user_version is {found} while this version wants {wanted}. Move that file away (or set user_version back to {wanted}) and try again — this version will neither read it nor replace it automatically.`
- Unreadable schema version: `Could not read the schema version of "{file}": {why}. The file is left untouched (neither archived nor replaced with an empty database) — confirm where it came from before deciding what to do with it.`

Warning when the schema version differs:

`Cannot use "{file}": database schema version {version} is not {wanted}; archived as "{archived}" and created an empty one`

`database-archived` notice:

`The database format was upgraded: the old database in "{file}" was archived to "{archived}", and the new database is empty (the old history was not migrated)`

## Uninstalling

`uninstall(app)` is async: it calls `await app.store.close()`, which waits for in-flight operations, closes the database connection in the worker and terminates the worker. It deletes neither `ai-zen.db`, the `-wal` / `-shm` files, the archived files, nor `logs/store.log`. Both `app.stop()` and `app.unuse("sqlite-store")` take this path, and the data is available again the next time the database is opened.

No built-in plugin depends on this plugin through `requires`, so `app.unuse("sqlite-store")` is not refused. Plugins state their dependency on the storage service in `needs`, which is checked at install time only.

## Related pages

- [Plugins](index.md): the plugin interface, assembly order and the built-in plugin list
- [Memory store](memory-store.md): the in-memory replacement for the preinstalled store
- [File blobs](file-blobs.md): the byte store that goes with the database
- [Runtime environment](../../host/reference.md): the file layout under the data root
- [SDK](../reference.md): `AppDeps`, `pathsFor` and `without`
- [Sessions](../../host/guide/sessions.md): session, message and inbox records
- [Model catalog](../../host/guide/settings.md): endpoints, text models and image models (`models.json`)
