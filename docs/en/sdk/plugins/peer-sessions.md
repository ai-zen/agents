# Peer sessions (peer-sessions)

`PeerSessionsPlugin` registers the source `peer-sessions` and offers `create_session`, `read_session_status`, `post_message`, `wake_session` and `update_session`, which let one session open a parallel session, post messages into an existing session, inspect or wake them, and change their name or lineage. Install the plugin when work should be delegated in parallel or when sessions need to talk to each other.

## What it provides

| Item | Value |
|---|---|
| Export | `PeerSessionsPlugin` |
| Plugin id | `peer-sessions` |
| Source id | `peer-sessions` |
| Candidate dimension | `tools`; all five candidates declare `requires: "sessions"` |
| Routes, settings, events, services | None |
| `requires` / `needs` | `needs`: `agents` (the `agent_id` enum and descriptions come from `app.agents`); `install` only calls `app.sources.register(peerSessionSource(app))`, and the tools use `app.sessions` and `app.agents` at run time |

## Tools

| Tool | Purpose | Parameters |
|---|---|---|
| `create_session` | Creates a new session (with `lineage` set to the caller) and delivers one message to it, returning as soon as the session exists | `prompt`, `agent_id`, `label`, `cwd` (optional) |
| `read_session_status` | Returns the session's current state and an excerpt of its latest answer | `session_id` |
| `post_message` | Delivers a message to an existing session | `session_id`, `content` |
| `wake_session` | Gives a session its agent back, optionally delivering one message | `session_id`, `message` (optional) |
| `update_session` | Changes a session's name or lineage (a new parent, or promotion to a main session) | `session_id`, `name` (optional), `lineage` (optional, may be `null`) |

Every tool answers with JSON:

- `create_session`: `{"session_id":"...","label":"..."}` plus a `hint` on success; `{"rejected":"<reason>","hint":"..."}` when refused, where the reason is `model-unresolved` (no model could be resolved: none on the definition and no `default_model`), `no-caller` (the caller's session record is gone), `agent-missing` (an explicit `agent_id` has no agent definition) or `workspace-missing` (`cwd` is not an existing directory). An absent `agent_id` keeps the agent recorded on the caller (its parameter schema enumerates the ids of the current agent definitions plus `null`, which means this session's agent, and its `description` lists the current definitions' `description` one per line, `No description` when missing and `No Agents available` when there are none, like `load_skill` and `load_mcp`). The new session's model is resolved from the agent definition's `model_id` and the `default_model` setting; no model can be named for it. A non-empty `label` becomes the session's name, and the returned `label` is the session's current name (the default name when none was given). A given `cwd` is resolved relative to the caller's workspace directory and handed to `workspace.ensure`: an existing workspace for that directory is reused, otherwise one is created (no directory is created; the path must exist); without `cwd` the session uses the caller's workspace.
- `read_session_status`: with no such record the answer is `{"found":false,"status":null,"hint":"..."}`; otherwise `{"found":true,"status":...,"alive":...,"label":...,"lastMessage":...,"hint":"..."}`. `alive: false` means no agent is behind the session, and then `status` is `null`; `status` is one of `working`, `pending` and `idle`; `lastMessage` is the first 300 characters of the latest assistant text, or `null` when there is none. The call reports a single moment's state and excerpt, never history or message counts.
- `post_message`: `{"accepted":true,"owned":...,"hint":"..."}` on success, where `owned` says whether the target session's `lineage` is the caller; `{"rejected":"<reason>","hint":"..."}` when refused, where the reason is `gone` (no such session record), `dead` (no agent, or the agent is gone) or `paused` (the inbox is not taking messages right now because `push` threw `input-paused`).
- `update_session`: `{"found":true,"name":"...","lineage":...,"hint":"..."}` on success; `{"found":false,"hint":"..."}` when there is no such session record; `{"found":true,"rejected":"<reason>","hint":"..."}` when refused, where the reason is `nothing-to-update` (neither `name` nor `lineage` was given), `lineage-self` (the parent was set to the session itself), `lineage-missing` (no such session record) or `lineage-cycle` (the target is already below it, so that parent would close a loop).
- `wake_session`: `{"found":false,"hint":"..."}` when there is no such session record; `{"found":true,"label":"...","delivered":<bool>,"hint":"..."}` on success, where `delivered` says whether the accompanying `message` was accepted (it is `false` when none was passed); `{"found":true,"label":"...","rejected":"model-unresolved","delivered":false,"hint":"..."}` when no model can be resolved.

## Behaviour

- The caller must belong to a session: with `ctx.session_id` missing, `post_message` and `wake_session` throw (`Cannot use "<tool>": this agent belongs to no session (an agent dispatched as a tool communicates through the session that called it)`), and `create_session` refuses with `no-caller`.
- Answers come back on their own: the creator of a session (the session its `lineage` points at) is its owner. Whenever a child session produces a new assistant answer (the latest assistant text, read when the agent goes `idle`), the host posts that answer to the owner as a message from the child; each answer is posted once. An attended child session is the exception: with the setting `attend_silences_reply` on (the default), an answer produced while someone is attending it stays there and is not posted to the owner (see [attendance](../../host/guide/sessions.md#attendance)). The call returns before that answer exists, and `create_session` does not wait for it either.
- Depth is unlimited: a child session receives the same five tools and may open sessions of its own; an answer goes only to the session that created it directly.
- `update_session` ignores ownership: any session may update any session as long as it knows the `session_id`. Writing `name` records `name_source` as `user`, so automatic naming no longer overwrites it; writing `lineage` changes the parent (`null` makes it a main session), after which answers produced while it is idle and unattended go to the new parent, `post_message`'s `owned` follows it, and a promoted main session is neither answered for nor reclaimed automatically. Nothing else changes (history, tools, agent, workspace, automatic handoff switch).
- A child session has a non-null `lineage`, so creating one injects no memory message (see [Context and models](../../host/guide/sessions.md)).
- Shape filtering: a session's shape comes from its `lineage` (`null` means `human`, anything else `child`). These five tools are available in both `human` and `child` sessions; only one-shot calls exclude them (together with `async_exec`, `async_timeout` and `async_cancel`), see [Capabilities overview and permissions](../../host/guide/capabilities.md).
- The five tools require no domain and no model input. Without the `session` plugin that provides `app.sessions`, `requires: "sessions"` makes them drop out with `missing-domain`.
- The tool descriptions and the `hint` texts are fixed English strings and do not follow the host language.

## Usage and configuration

```ts
app.use(new PeerSessionsPlugin());
```

- Optional plugin, assembled by `agents-host`; register it before `app.start()`.
- The permission dimension is `permissions.tools`.

## Relations to other modules

- [Sessions](../../host/guide/sessions.md): the overview of the peer-session tools and rules; inboxes, shapes and message sources.
- [Context and models](../../host/guide/sessions.md): memory injection on root sessions and its absence on child sessions.
- [Background tasks](async-tasks.md): the other tools excluded from one-shot calls.
- [Capabilities overview and permissions](../../host/guide/capabilities.md): shape filtering, `missing-domain` and permission verdicts.

## Related links

- [Plugins](index.md)
- [Tools](../../host/guide/capabilities.md)
