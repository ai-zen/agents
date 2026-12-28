# Search plugin (search)

The `search` plugin provides `app.search`: full-text search over message bodies and session names, mounted as the `search.messages` and `search.sessions` procedures, and it registers the source `session-search`, which offers the two retrieval tools `find_session_content` and `read_session_content` to the model. It is preinstalled on `App`. The matching is done by the store; this plugin normalises the input, shapes the results and wraps the tools.

## What it provides

| Item | Content |
|---|---|
| Exports | `SearchPlugin`, `Search`, `searchRoutes`, `searchHitSchema`, `FIND_SESSION_CONTENT_TOOL`, `READ_SESSION_CONTENT_TOOL`, `createSessionSearchTools`, `SessionSearchSource` and the types `MessageSearchScope`, `SearchHit`, `SessionSearchDeps` from the package root; the plugin directory also exports `MessageSearchOptions`, `SessionSearchOptions`, `SearchDeps` and the matching and snippet helpers of `search/text.ts` |
| Plugin id | `search` |
| Service field | `app.search` (`Search`) |
| Source id | `session-search` (candidate dimension `tools`, required domain `sessions`) |
| Tools | `find_session_content`, `read_session_content` |
| Routes | `search.messages`, `search.sessions` (`searchRoutes`) |
| Index | Message search uses the store's full-text index (with `sqlite-store` the FTS5 virtual table `session_messages_fts`, tokenizer `trigram`) |
| Settings | Registers no field |

`install` creates the `Search` instance, puts it on `app.search`, registers the `session-search` source and adds `searchRoutes` to `app.routes`.

## Procedures

`search.messages`

```
{ keyword, within?: { session_id } | { session_ids } | { workspace_id }, limit }  →  { messages: SearchHit[] }
```

`search.sessions`

```
{ keyword, workspace_id?, limit }  →  { sessions: SessionWireRow[] }
```

`limit` is required and must be a positive integer; neither procedure has a paging parameter. All three kinds of `within` are handed to the store as given: an empty `session_ids` array answers an empty result.

## Model tools

Both tools are offered only to agents that belong to a session (the caller's `ctx.session_id` must point at an existing session), and both are excluded from one-shot calls. The caller's session decides the workspace and the handoff chain: `scope: "workspace"` covers every session of that workspace (archived ones included); `scope: "lineage"` covers the current session and the archived sessions reached by following `handoff_from` backwards.

`find_session_content`

```
{ query, session_id?, scope?: "workspace" | "lineage", limit? }  →  { hits, truncated? }
```

- `scope` defaults to `"workspace"`; `limit` defaults to 8 and is at most 20; a blank `query` or an argument of the wrong type answers a plain explanation. A `session_id` that lies outside the chosen scope answers `{"rejected":"out-of-scope","hint":...}`, and an unknown session answers `session-missing`.
- Each hit is `{ session_id, session_name, message_id, role, created_at, archived, snippet }`: `archived` is `archived_at != null` on the session row, and `snippet` uses the same excerpt rule as the procedures; the whole message is never returned. When more hits exist than `limit`, the result carries `truncated: true`.
- Hidden messages do not take part in the search.

`read_session_content`

```
{ session_id, message_id, before?, after? }  →  { session_id, session_name, message, before, after }
```

- `before` and `after` default to 2 and are at most 10, taking that many messages around the target in write order; `message` and the context entries are `{ id, role, created_at, content }`, with the content returned as stored (content-section arrays are not flattened).
- Hidden messages can be read back by `session_id` and `message_id`.
- The target session has to be in the current workspace or in the caller's handoff chain, otherwise the answer is `{"rejected":"out-of-scope","hint":...}`; an unknown session answers `session-missing`, and an unknown message in that session answers `message-missing`.
- When the whole result of either tool exceeds `max_tool_output`, the full result is written to a temporary directory following `guardOutput` and the model receives an `outputTooLarge` answer with `head` / `tail` previews.

Scope boundary: there is no cross-workspace scope; searching and reading cover only the same workspace or the caller's handoff chain.

## Hit rows

Fields of `SearchHit`:

| Field | Meaning |
|---|---|
| `message_id` | Id of the matching message |
| `session_id` | Session the message belongs to |
| `session_name` | Name of that session |
| `snippet` | Excerpt of at most 160 characters (`SNIPPET_LENGTH`); the 40 characters (`SNIPPET_LEAD`) before the match are kept as well |
| `message` | The matching message itself |

`search.sessions` returns session rows folded through `sessions.wireRowOf`, so cells claimed for sessions by other plugins (for example the `auto_handoff` flag and thresholds of the handoff plugin) appear in the result.

## Matching rules

- The keyword is trimmed first; an empty keyword (including one of spaces only) skips the query and returns an empty result.
- The text searched in a message comes from its text sections: a string body is used as it is, an array of content sections contributes only the `type: "text"` sections, and runs of whitespace are collapsed; the store writes that text along with the message.
- A keyword of 3 characters or more uses the full-text index; shorter keywords fall back to substring matching (`LIKE` with `sqlite-store`, escaping `%`, `_` and `\`). Short keywords therefore still match, they just scan the table.
- Hidden messages (`hidden` set) never take part in message search.
- Message hits are ordered by the message `created_at` descending, then by write order within the session descending. Session hits match the session `name` only and are ordered by `pinned`, then `created_at` descending.
- With `session_ids`, only the listed sessions are searched; archived sessions take part like any other session.
- Only messages whose session record still exists are returned: the search joins messages with `sessions`.

## Relation to other modules

- Service dependency: `app.store` (`SearchDeps` takes the store only); the tools additionally read `app.sessions`, `app.search`, `app.settings` and `app.translator` (`SessionSearchDeps`). Both `sqlite-store` and `memory-store` implement the same search interface with the same semantics.
- Handoff: [Handoff](handoff.md) writes `handoff_from` and `archived_at` on session rows when it swaps; the `lineage` scope collects archived sessions by following `handoff_from`.
- Sessions and messages: the searched data is the `sessions` and `session_messages` tables written by the session plugin, so creating, renaming and deleting a session decides what can be found, see [Sessions](../../host/guide/sessions.md).

## Uninstalling

The plugin has no `uninstall`: `app.unuse("search")` and `app.stop()` remove the `search.*` routes, the `app.search` field and the `session-search` source, so the two tools disappear from later assemblies while the index and the data stay. Without the plugin those names are absent from the route table and calling them answers `procedure-missing`.

## Related pages

- [Plugins](index.md): the plugin interface and assembly order
- [Sessions](../../host/guide/sessions.md): session rows and message records
- [SQLite store](sqlite-store.md): the `session_messages_fts` index and `searchText`
- [Memory store](memory-store.md): the in-memory implementation of the same search interface
