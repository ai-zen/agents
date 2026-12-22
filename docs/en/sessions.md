# Sessions

A session is **a conversation inside one workspace**, and the unit in which the host assembles an agent. The session row lives in the database, the live agent lives in memory; after a host restart the session is still there and wakes up from the stored record.

## Workspaces

A workspace binds a directory to an id:

```json
{ "id": "…", "cwd": "/home/you/project", "name": "project", "createdAt": 1766300000000 }
```

- `workspace.ensure { cwd, name? }`: `cwd` is resolved to an absolute path and has to be an existing directory; if that directory already has a workspace the row is returned, otherwise one is created with `name` defaulting to the directory name.
- `workspace.list`, `workspace.rename { workspaceId, name }`, `workspace.remove { workspaceId }` (takes its sessions with it), `workspace.files { workspaceId, query? }` (the file list behind `@` completion, answering `state: "scanning" | "ready"`).
- `workspace.reload { workspaceId }`: re-reads config and definitions, rescans the tool/skill/MCP sources, and returns a report — see [Capabilities](capabilities.md).

## The session row

| Field | Meaning |
|---|---|
| `id` | The session id |
| `workspaceId` | Which workspace it belongs to |
| `name` | Display name; a new session starts with an ISO timestamp |
| `nameSource` | Where the name came from: `default` (still that timestamp) / `auto` (titled automatically) / `user` (`session.rename`) / `handoff` (an archive session after a swap) |
| `pinned` | Pinned |
| `agentId` | Which agent definition it uses |
| `modelId` | The model id this session uses |
| `thinkingLevel` | Thinking level, may be empty |
| `lineage` | Who opened it (peer sessions); `null` for a root session |
| `createdAt` / `updatedAt` | Milliseconds |
| `ext` | Extension cells claimed by plugins (for example `handoff`'s `autoHandoff` and the two thresholds) |

The session view returned in lists and streams adds `alive`, `state` (`working` / `pending` / `idle`), `queued` (how many entries are in the inbox), `inputPaused`, `outputPaused` and `handingOff`. `alive: false` means the row exists but no agent is running it. The view carries its id in `id` only; the `sessionId` on live frames is the frame's own field (which session the frame belongs to) and has nothing to do with the view.

## Creating a session

```
session.create { workspaceId, agentId? }  →  { session: <session row> }
```

Without `agentId` the definition named by `defaultAgent` is used. If `defaultAgent` is empty or that definition does not exist, the session is still created but its row carries a placeholder id: it wakes with no prompt and no permissions, and the log names the problem.

The model is resolved at creation and the resolved `modelId` is written onto the row; `session.setModel` can change it later.

Other paths into a session do not go through this route: the peer-session tool `create_session` and ACP's `session/new` create sessions too, while `runtime.agent.runOnce` is a one-shot call that leaves no session row.

## Three-level model resolution

| Order | Source |
|---|---|
| 1 | `modelId` on the session row |
| 2 | `modelId` on the agent definition |
| 3 | `defaultModel` from settings (read in the workspace scope) |

With none of the three it fails with `model-missing` and says which level was missing. The model has to exist in the catalog and its endpoint needs a `baseUrl`, otherwise the same `model-missing`; an unsupported `family` fails with `model-family-unsupported`. The catalog itself is in [Settings](settings.md).

## Thinking levels

`thinkingLevel` is a field on the session row; the kernel takes `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. Any other string is not refused and not used either: a warning is logged and the request goes out without a reasoning level. When empty, the model's own `defaultParams.reasoningLevel` applies.

```
session.setModel { sessionId, modelId?, thinkingLevel? }   // level is an older name for thinkingLevel
```

When a model lists its own `reasoningLevels` (most factory models do), clients use that list to decide which levels to show.

## What the history contains

The beginning of a session's history is fixed when the session is created:

1. The `messages` of the agent definition (usually one `system`), copied;
2. For a root session (`lineage` is `null`), one more **memory** message: `<data root>/v2/memory/memory.md` is injected as a hidden system message with the source label for memory. Above 4096 characters only the first 4096 are taken, with a note saying it was truncated; a missing file yields a note saying where memory lives and how to edit it. The same message tells the model that edits take effect in sessions created afterwards, not in this one.
3. When the caller passed a `systemPrompt`, one more hidden message.

After that the history only grows at the end — the prefix stays put, so the provider keeps hitting its prefix cache. Memory is read once at creation, not on every request; to pick up a new memory, create a session (or hand off, which re-reads it).

When an agent definition is edited the host pushes a notice (`definition-reloaded`) to every live session using it and restarts them under the new definition: running turns are interrupted, queued messages are kept, and **new prompt text applies only to sessions created afterwards** — this session's prompt stays as it was. The restart does not break the session's update stream: `session.update` delivers a fresh `_session` frame (`alive: true`) and the new session's updates keep arriving on the same subscription.

## Talking to a session

```
session.push { sessionId, content, priority?, source?, idempotencyKey? }
          →  { sessionId, messageId }
```

| Input | Meaning |
|---|---|
| `content` | A string, or an array of content blocks (text and images) |
| `priority` | `high` (default) or `low` |
| `source` | Without it the message reads as the user's own; a non-empty string becomes `{ kind: "system", label: <label> }` |
| `idempotencyKey` | 1 to 255 characters; the same key with the same body adds no message and runs nothing, the same key with a different body conflicts |

`high` can be taken in the gap after the current batch of tools; `low` is seen only after that batch is done. Queued entries are visible through `session.inbox` and dropped by `session.clearInbox` (which answers how many were cleared). `session.push` needs an agent running that session (`alive`); otherwise it fails with `session-missing`. A closed input gate fails with `input-paused`.

## States, gates and stopping

| State | Meaning |
|---|---|
| `working` | A batch is running |
| `pending` | The inbox still holds input nobody took |
| `idle` | Nothing is owed |

Two gates: the input gate decides whether new deliveries are taken, the output gate whether queued messages are picked up (`session.gates { sessionId, inputPaused?, outputPaused? }`; it answers `{ session }`).

| Route | What it does |
|---|---|
| `session.cancel` | Interrupts the in-flight request; queued entries stay; the loop carries on afterwards (aborted history is normalised by `abortedMessageStrategy` / `abortedToolRoundStrategy`) |
| `session.close` | Kills the agent and drops the queue; the row and history remain, and a later `session.wake` picks them up |
| `session.delete` | Removes the row, messages and assets — not recoverable |
| `session.continue` | Lets a `pending` session carry on; answers `{ session }` |
| `session.wake` | Wakes it: assembles model, tools and prompt, starts the agent |
| `session.resume` | Wakes it and accepts a `systemPrompt` (the route passes the id only) |
| `session.rewind { messageId }` | Takes back everything after that message; returns the content and the count removed |
| `session.cost` | Message and asset counts for the session |
| `session.rename` / `session.pin` / `session.retitle` | Rename / pin / title again |
| `session.list { workspaceId? }` / `session.open { sessionId }` / `session.history { sessionId, after? }` | List (`{ sessions }`) / session plus history plus inbox in one go / incremental history |

Automatic titling (`session.retitle`, and the titling after the first answer) only touches sessions whose `nameSource` is still `default`; it sends one non-streaming request with `namingModel` (when set) or the session's own model, asking for a name of at most 60 characters and 6 words.

## Thresholds and the guard

Both lines are **absolute token counts**, measured as `usage.prompt_tokens` of the most recent assistant message:

| Line | Factory value | When hit |
|---|---|---|
| Handoff line `handoff` | `400_000` | Triggers a handoff while idle (whether it asks first depends on `autoHandoff`) |
| Guard line `guard` | `800_000` | The next request is stopped with a sentence saying how much was used and what the line is |

Precedence: **thresholds on the session > `tokenThresholds` in the agent definition > factory values**.

- A definition writes `tokenThresholds: { handoff: 400000, guard: 800000 }`. With `handoff` and `guard` installed both cells are required numbers and `handoff` has to be lower than `guard` (otherwise `agent-thresholds-inverted`; a missing number is `agent-thresholds-missing`).
- A single session can override them: `session.updateThresholds { sessionId, handoffThreshold, guardThreshold }`, where `null` means "back to the definition / factory value". A session with no guard threshold anywhere has no guard.
- Both lines are judged at turn boundaries.

## Automatic handoff

`ext.handoff.autoHandoff` is a per-session switch: root sessions start with it off, sessions opened by another session start with it on.

- When idle and the measured usage **exceeds** the handoff line without reaching the guard line (reaching the guard is a block, not an automatic handoff): with the switch on, the host starts a self handoff at once (`mode: "self"`, `kind: "swap"`); with the switch off it hangs a form on the session asking the user (self handoff / independent handoff / no handoff, `blocking: false`). A session that answered "no" is not asked again.
- The switch is changed with `session.updateAutoHandoff { sessionId, autoHandoff }`.

## Handoff

```
handoff.start { sessionId, mode?, kind? }  // mode: self (default) | summary; kind: swap (default) | document
handoff.status { sessionId }  →  { handingOff }
handoff.cancel { sessionId }  →  { cancelled }
```

| Kind | What it does |
|---|---|
| `kind: "document"` | Writes a handoff document only; memory and history do not move |
| `kind: "swap"` (default) | Writes the document and then swaps: everything except the preset messages moves into a new archive session, and this session carries on |

| Executor | What it is |
|---|---|
| `mode: "self"` (default) | This session's own agent stops working and writes the document, able to check the actual state on disk with tools; during that round only writing that one document is allowed — other writing tools (`write` / `edit` / `batch_edit`) are refused with a reason |
| `mode: "summary"` | A separate call is fed the serialised history and writes the document; this session's tools are not touched |

Starting a handoff needs the session to be idle with an empty inbox; `self` also needs the output gate open, otherwise `handoff-busy` / `handoff-output-paused`.

The document lands in the project at `<cwd>/.ai-zen/handoffs/<YYYYMMDD-HHMMSS>.md`; anything under 400 bytes counts as not written (`MIN_HANDOFF_BYTES`). The structure comes from the skill whose id is `handoff`; without it the built-in nine-section fallback template is used.

After a swap:

- The session you talk to is still the same one (same `id`), holding only the preset messages, a hidden breakpoint message pointing at the document path, **a re-read memory**, and a high-priority instruction (source label `handoff-resume`) telling it to read the document first and then carry on;
- The moved history sits in a new **archive session**: same workspace, same model, same `lineage`, `nameSource` is `handoff`, `autoHandoff` is off, and it takes no new messages;
- The preset messages are untouched and memory is re-read from the same file — if the file did not change the text is byte-identical, so the prefix cache still hits.

Failures and cancellations raise notices (`handoff-failed` / `handoff-cancelled` / `handoff-document`); `handoff.cancel` leaves the handoff state and leaves history alone. The document round closes the output gate and reopens it when it ends (success, failure or cancellation); only when you stop the round yourself (`session.cancel` / `agent.abort()`, which is not a handoff cancellation and is reported as `handoff-failed`) does the gate stay closed until you continue explicitly.

## Two live streams

| Stream | Input | What you get |
|---|---|---|
| `session.update` | `{ sessionId }` | What is happening in one session: each frame is `{ sessionId, update }` |
| `session.watch` | none (`z.void()`; a client calls `subscribe(undefined, …)`) | View changes across sessions: `snapshot` first, then `changed` and `removed` |

`session.watch` opens with `{ kind: "snapshot", sessions: [...] }`, then `{ kind: "changed", session }` per change and `{ kind: "removed", sessionId }` per removal.

Values of `update.sessionUpdate` in `session.update`:

| Value | Carries |
|---|---|
| `user_message` | A user message arrived |
| `agent_message_chunk` / `agent_thought_chunk` | Incremental text of the answer / of the thinking |
| `agent_message` | A settled message (with `usage`) |
| `state_update` | `running` / `pending` / `idle`, with `stopReason` on idle (`end_turn`, `max_tokens`, `max_turn_requests`, `refusal`, `cancelled`, `error`) and `error` |
| `_message_removed` | A message was taken back (with a `removed` count) |
| `_notice` | A session notice |
| `_handoff` | Handoff state changed |
| `_request_open` | A request is open (with `messageId`) |
| `_inbox` | The inbox changed |
| `_paused` | The input or output gate opened or closed |
| `_session` | The session row/view changed (may be `null`) |
| `_form` | The form hanging on this session changed |

Disconnecting a subscription does not affect the session: history lives on the host, and `session.open` or `session.history` reads it after a reconnect.

## Peer sessions

A session can open another session to work in parallel, and can post a message to an existing one. The four tools come from the `peer-sessions` plugin:

| Tool | What it does |
|---|---|
| `create_session` | Opens a new session and delivers one message into it: `prompt`, `agentId`, `modelId`, `label` |
| `post_message` | Posts a message into an existing session |
| `read_session_status` | Reads its current state and the beginning of the last thing it said (cut at 300 characters) |
| `wake_session` | Wakes an idle session, optionally delivering a message |

What you can expect:

- A new session carries `lineage` (who opened it), and the session that opened it is its owner. **Its answers are delivered back to the owner on their own**, with nothing to poll; posting into a session someone else owns is the other case — answers go to its owner, and whoever posted can only look once with `read_session_status` instead of waiting.
- Opening a session does not wait: `create_session` returns as soon as the session exists (`sessionId` and `label`); opening is not limited by depth, and neither is posting (any session may post to any other).
- With no model resolvable (no session override, no `modelId` on the definition, no `defaultModel`) `create_session` answers `model_unresolved`, and so does `wake_session`; posting to a session with no agent left or already deleted answers `dead` / `gone` / `paused`.
- A child session's `lineage` is not `null`, so no memory message is injected into it.
- A one-shot call (`runtime.agent.runOnce`) has no session, and the four peer tools plus `async_exec` / `async_timeout` are not given to it.
