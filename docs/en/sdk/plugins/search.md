# Search plugin (search)

The `search` plugin provides `app.search`: full-text search over message bodies and session names, mounted as the `search.messages` and `search.sessions` procedures. It is preinstalled on `App`. The matching is done by the store; this plugin only normalises the input and shapes the results.

## What it provides

| Item | Content |
|---|---|
| Exports | `SearchPlugin`, `Search`, `searchRoutes`, `searchHitSchema` and the types `MessageSearchScope`, `SearchHit` from the package root; the plugin directory also exports `MessageSearchOptions`, `SessionSearchOptions`, `SearchDeps` and the matching and snippet helpers of `search/text.ts` |
| Plugin id | `search` |
| Service field | `app.search` (`Search`) |
| Routes | `search.messages`, `search.sessions` (`searchRoutes`) |
| Index | Message search uses the store's full-text index (with `sqlite-store` the FTS5 virtual table `session_messages_fts`, tokenizer `trigram`) |
| Settings | Registers no field |

`install` creates the `Search` instance, puts it on `app.search` and adds `searchRoutes` to `app.routes`.

## Procedures

`search.messages`

```
{ keyword, within?: { sessionId } | { workspaceId }, limit }  →  { messages: SearchHit[] }
```

`search.sessions`

```
{ keyword, workspaceId?, limit }  →  { sessions: SessionWireRow[] }
```

`limit` is required and must be a positive integer; neither procedure has a paging parameter.

## Hit rows

Fields of `SearchHit`:

| Field | Meaning |
|---|---|
| `messageId` | Id of the matching message |
| `sessionId` | Session the message belongs to |
| `sessionName` | Name of that session |
| `snippet` | Excerpt of at most 160 characters (`SNIPPET_LENGTH`); the 40 characters (`SNIPPET_LEAD`) before the match are kept as well |
| `message` | The matching message itself |

`search.sessions` returns session rows folded through `sessions.wireRowOf`, so cells claimed for sessions by other plugins (for example the `autoHandoff` flag and thresholds of the handoff plugin) appear in the result.

## Matching rules

- The keyword is trimmed first; an empty keyword (including one of spaces only) skips the query and returns an empty result.
- The text searched in a message comes from its text sections: a string body is used as it is, an array of content sections contributes only the `type: "text"` sections, and runs of whitespace are collapsed; the store writes that text along with the message.
- A keyword of 3 characters or more uses the full-text index; shorter keywords fall back to substring matching (`LIKE` with `sqlite-store`, escaping `%`, `_` and `\`). Short keywords therefore still match, they just scan the table.
- Hidden messages (`hidden` set) never take part in message search.
- Message hits are ordered by the message `createdAt` descending, then by write order within the session descending. Session hits match the session `name` only and are ordered by `pinned`, then `createdAt` descending.
- Only messages whose session record still exists are returned: the search joins messages with `sessions`.

## Relation to other modules

- Service dependency: `app.store` (`SearchDeps` takes the store only). Both `sqlite-store` and `memory-store` implement the same search interface with the same semantics.
- Sessions and messages: the searched data is the `sessions` and `session_messages` tables written by the session plugin, so creating, renaming and deleting a session decides what can be found, see [Sessions](../../host/guide/sessions.md).

## Uninstalling

The plugin has no `uninstall`: `app.unuse("search")` and `app.stop()` remove the `search.*` routes and the `app.search` field, while the index and the data stay. Without the plugin those names are absent from the route table and calling them answers `procedure-missing`.

## Related pages

- [Plugins](index.md): the plugin interface and assembly order
- [Sessions](../../host/guide/sessions.md): session rows and message records
- [SQLite store](sqlite-store.md): the `session_messages_fts` index and `searchText`
- [Memory store](memory-store.md): the in-memory implementation of the same search interface
