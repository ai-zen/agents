# Thresholds and handoff

When a session approaches its context limit, handoff moves the work into a fresh context: the host writes a handoff document first and then decides whether to switch sessions.

## Thresholds and guard

Both thresholds count **absolute tokens**, measured on `usage.prompt_tokens` of the latest assistant message:

| Threshold | Factory value | Effect when reached |
|---|---|---|
| Handoff line `handoff` | `400_000` | Triggers handoff while idle (ask first or switch directly depends on `autoHandoff`) |
| Guard line `guard` | `800_000` | The next request is refused with a note of the usage and the line |

Precedence: **thresholds on the session > `tokenThresholds` on the agent definition > factory values**.

- Write `tokenThresholds: { handoff: 400000, guard: 800000 }` in the definition file. Each field is checked by its own plugin: with `handoff` installed, `tokenThresholds.handoff` must be a number; with `guard` installed, `tokenThresholds.guard` must be a number; a missing number gives `agent-thresholds-missing`. When both are given, `handoff` must be smaller than `guard`, otherwise `agent-thresholds-inverted`.
- A session can override them with `session.updateThresholds { sessionId, handoffThreshold, guardThreshold }`; `null` restores the definition or factory value. When no guard line is defined anywhere, guarding is off.
- Operations such as `session.gates` do not affect the thresholds; they are judged at turn boundaries only.

## Automatic handoff

`ext.handoff.autoHandoff` is a switch on the session: `false` by default for root sessions (set at creation), `true` for sessions created by another session.

- While idle, if usage is **above** the handoff line and below the guard line (at the guard line there is no automatic handoff, only the refusal above): with the switch on, a self handoff starts immediately (`mode: "self"`, `kind: "swap"`); with it off, a form is placed on the session asking the user (self handoff / independent handoff / no handoff, `blocking: false`). A session where "no handoff" was chosen is not asked again.
- Change the switch with `session.updateAutoHandoff { sessionId, autoHandoff }`.

## Starting a handoff

```
handoff.start { sessionId, mode?, kind? }  // mode: self (default) | summary; kind: swap (default) | document
handoff.status { sessionId }  →  { handingOff }
handoff.cancel { sessionId }  →  { cancelled }
```

| Kind | Effect |
|---|---|
| `kind: "document"` | Writes the handoff document only; memory and history stay as they are |
| `kind: "swap"` (default) | Writes the document and swaps: history other than the preset messages moves into a new archive session, and the current session continues |

| Mode | Description |
|---|---|
| `mode: "self"` (default) | The session's own agent writes the document after stopping its current work, so it can verify the real state on disk with tools; in this round only writes to the handoff document are allowed, other write tools (`write` / `edit` / `batch_edit`) are blocked with a reason |
| `mode: "summary"` | A separate call receives the serialised history and writes the document; the session's tools are not used |

Starting a handoff requires the session to be idle with an empty queue; `self` additionally requires the output gate to be open, otherwise `handoff-busy` / `handoff-output-paused` is returned.

The document lands at `<cwd>/.ai-zen/handoffs/<YYYYMMDD-HHMMSS>.md`; anything under 400 bytes counts as not written (`MIN_HANDOFF_BYTES`). The structure comes from the skill with id `handoff` in the skill directories; when absent, a built-in template is used.

## After a swap

- The current session (same `id`) keeps only the preset messages, one hidden breakpoint message pointing at the document path, **a freshly read memory**, and a high-priority note (source label `handoff-resume`) telling the agent to read the document before continuing;
- The moved history lives in a new **archive session**: same workspace, same model, same `lineage`, `nameSource` is `handoff`, `autoHandoff` is off, and it accepts no new messages;
- The preset messages stay identical and memory is read again from the same file; when the file is unchanged the content is byte-identical, so the prefix cache still hits.

## Notices and interruption

Failures and cancellations both send notices (`handoff-failed` / `handoff-cancelled` / `handoff-document`); `handoff.cancel` leaves the handoff state and keeps the history. The session writing the document closes the output gate and reopens it at the end (success, failure or cancellation); only when you stop that round yourself (`session.cancel` / `agent.abort()`, which does not count as cancelling the handoff and is reported as `handoff-failed`) does the gate stay closed until you continue explicitly.
