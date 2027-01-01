# Handoff (handoff)

`HandoffPlugin` (id `handoff`) writes a handoff document when a session approaches its context limit and can swap the history into an archived session; it also provides the usage-threshold cells on a session, automatic handoff, and the handoff procedures. Install it when sessions need usage thresholds and handoff. For the precedence of the thresholds, the document layout and the state of a session after a swap, see [Thresholds and handoff](../../host/guide/sessions.md).

## What it provides

| Item | Value |
|---|---|
| Exports | `HandoffPlugin`, `Handoff`; the package root also exports the swap helpers `commitSwap`, `createResumeInstruction`, `earlierArchivesOf`, `rollbackSwap`, `traceBeforeSwap`, `archiveNoteMessage` and `ARCHIVE_SOURCE_LABEL` |
| Plugin id | `handoff` |
| Service | `app.handoff` (`Handoff`): `startDocument`, `cancelDocument`, `updateAutoHandoff`, `hasDeclinedHandoff`, `askThenHandoff`, `arm`, `disarm`, `gateAt`, `forget`, `forgetAgent` |
| Procedures | `handoff.start`, `handoff.cancel`, `handoff.status`, `session.updateAutoHandoff` |
| Row cells | The `handoff` cell of session rows (`auto_handoff`, `handoff_threshold`, `guard_threshold`) and the `handoff` cell of definition rows (`handoff_threshold`) |
| Notices | `handoff-document` (`success`), `handoff-cancelled` (`info`), `handoff-failed` (`error`) |
| Pipeline | `idle` (automatic handoff); `toolStart` / `toolEnd` / `outerLoopStart` / `outerLoopEnd` / `abort` / `stop` / `kill` (write restriction and end detection for a self-handoff round) |
| Events | Subscribes to `session.agentRemoved` and `session.removed` to drop that session's handoff state |
| `requires` / `needs` | None |

## Starting and cancelling

| Procedure | Notes |
|---|---|
| `handoff.start { session_id, mode? }` → `{ session }` | `mode` is `self` (default) or `summary`. The call returns as soon as the handoff has started; the document is written in the background, and the outcome is observed through notices and `handoff.status` |
| `handoff.status { session_id }` → `{ session }` | Returns the session view; `handing_off` says whether a handoff is in progress |
| `handoff.cancel { session_id }` → `{ session }` | Cancels the handoff in progress and returns the session view; `handing_off` stays `false` when there is none |
| `session.updateAutoHandoff { session_id, auto_handoff }` → `{ session }` | Sets the automatic handoff switch of the session (`off` / `on` / `smart`) and returns the updated session view |

`handoff.start` checks the session before it starts and answers with an error when:

| Error code | Condition |
|---|---|
| `session-missing` | The session is not in the store, or it has no running agent right now |
| `handoff-busy` | A round is still running, or messages are still waiting in the queue |
| `handoff-in-progress` | The session already has a handoff in progress |

Failures while the document is being written are not reported to the caller: success, failure and cancellation arrive as the `handoff-document`, `handoff-failed` and `handoff-cancelled` notices, and a failure is also logged (`Cannot finish the handoff of session "{session_id}": {why}`).

## Document and thresholds

- The document is written to `<cwd>/.ai-zen/handoffs/<YYYYMMDD-HHMMSS>.md`; a document smaller than 400 bytes counts as not written.
- The template comes from the skill with id `handoff` in the skill directories, falling back to the built-in template; that lookup does not go through `permissions.skills` (see [Skills (skills)](skills.md)).
- `self` has the session's own agent write the document, and during that round only the `write` call for that document is allowed. `summary` runs a separate non-streaming request, so the model must support that usage (otherwise the answer is `model-not-completable`). A missing workspace record answers `workspace-missing`; a session without a `write` tool answers `handoff-no-write-tool`.

The handoff line is read in this order: `handoff_threshold` on the session row (written by `session.updateThresholds`, see [Guard (guard)](guard.md)) > `token_thresholds.handoff` in the agent definition file > the factory value `400000`.

- With this plugin installed, `token_thresholds.handoff` is required and must be a number when a definition is created or modified (`agents.create` / `agents.update`); a missing value answers `agent-thresholds-missing`.
- A value in the file that is not a non-negative number falls back to the factory value and is logged as a warning.
- When `handoff_threshold` on the session row is `null`, the definition value or the factory value applies.

## Automatic handoff

The `idle` stage compares `usage.prompt_tokens` of the last assistant message with the two thresholds. When the usage is above the handoff line and has not reached the guard line:

| Session switch | Behaviour |
|---|---|
| `on` | Starts a handoff with `mode: "self"` |
| `smart` (default) | Same as `on` when nobody is attending the session; same as `off` when someone is |
| `off` | Attaches a form to the session asking how to hand off (self handoff / separate handoff / no handoff) with `blocking: false`; once "no handoff" is chosen, the session is not asked again until it is removed |

The switch defaults to `off` for a root session and to `smart` for a session created by another session. A usage at or above the guard line never triggers an automatic handoff. A failed automatic handoff pushes a `handoff-failed` notice.

The de-duplication of pending asks and the "no handoff" choice live on a `HandoffAsk` instance owned by the `Handoff` service and are cleared when the session is removed (`forget`).

## Archive pointer and resume instruction

When a handoff succeeds, two fields are written on session rows (no schema migration, see [Session (session)](session.md)):

- The moved history lands on a new archived session row carrying `archived_at` (the moment of the swap) and `handoff_from` (the old row's own `handoff_from`, that is the earlier archive, or `null`).
- The current row's `handoff_from` points at the new archived session id. Following `handoff_from` backwards walks the whole archive chain; `earlierArchivesOf` returns the chain before a given archived row.

The high-priority message pushed into the current session after a swap (source label `handoff-resume`) states the archived session id taken over this time and, when present, the earlier archived chain, and mentions that `find_session_content` and `read_session_content` can search and read those old sessions. It is an ordinary user message stored in the history; the current session's own id is given by the session id message in its context (`Your session id is <id>.`, injected by the session plugin at creation and re-inserted on a swap), and the resume note does not repeat it.

One searchable system message is appended to the tail of the archived session's history (source label `存档`, not hidden): `This session has been archived; its session id is <archived_id>.` (Chinese source: `该会话已存档，会话 id 为 {session_id}。`), so anyone reading the archive later with `find_session_content` / `read_session_content` can confirm the archived session's id.

## Relations to other modules

- [Guard (guard)](guard.md): `GuardPlugin` requires this plugin (`requires: ["handoff"]`) and reads the session and definition cells claimed here; `session.updateThresholds` is provided by `guard`.
- Sessions: [Session (session)](session.md) keeps the handoff state that `handoff.status` and `handoff.cancel` read (for the meaning, see [Sessions](../../host/guide/sessions.md)); the archived session, the hidden breakpoint message, the archive note at the tail of the archive, the re-inserted session id message and the resume instruction labelled `handoff-resume` are written by this plugin (see [Thresholds and handoff](../../host/guide/sessions.md)).
- [Skills (skills)](skills.md): source of the handoff template.
- [Plugins](index.md): the plugin interface and the built-in plugin list.

## Related links

- [Thresholds and handoff](../../host/guide/sessions.md)
- [Guard (guard)](guard.md)
- [Agent definitions](../../host/guide/settings.md)
- [Plugins](index.md)
