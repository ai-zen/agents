# Guard (guard)

`GuardPlugin` (id `guard`) compares the input token usage with the guard line before a request is sent and blocks the request with an explanation once the line is reached; it also provides `session.updateThresholds`, which overrides the handoff line and the guard line per session. Install it together with [Handoff (handoff)](handoff.md) when a request must be stopped before the context exceeds what the model accepts.

## What it provides

| Item | Value |
|---|---|
| Exports | `GuardPlugin`, `Guard` |
| Plugin id | `guard` |
| Service | `app.guard` (`Guard`): `judge`, `updateThresholds` |
| Procedures | `session.updateThresholds` |
| Row cells | The `guard` cell of definition rows (`guardThreshold`) |
| Notices | `guard-blocked` (`warning`) |
| Pipeline | `innerLoopStart` |
| `requires` | `handoff` |
| `needs` | `definitions`, `sessions` |

`requires: ["handoff"]` is there because the two threshold cells on session rows and definition rows are claimed by `handoff`: without it, `start()` does not install this plugin.

## Verdict and blocking

The guard line counts absolute tokens, measured on `usage.prompt_tokens` of the last assistant message. Once the usage reaches or exceeds the guard line, the `innerLoopStart` stage blocks the request and returns this sentence as the reason:

```
This request was not sent: the input used {used} tokens, exceeding the guard threshold of {guard}. Switch models, hand off this session, or clear the history, then try again.
```

At the same time a `guard-blocked` warning notice is pushed to the session, with the same text as the reason. While the usage and the guard line of the same agent stay unchanged, only one notice is kept; a changed usage produces a new one with the new numbers. Nothing is judged while the session has no assistant message yet.

## Where the line comes from

The guard line is read in this order: `guardThreshold` on the session row > `tokenThresholds.guard` in the agent definition file > the factory value `800000`.

- With this plugin installed, `tokenThresholds.guard` is required and must be a number when a definition is created or modified (`config.agents.create` / `config.agents.update`); a missing value answers `agent-thresholds-missing`.
- A definition that gives both `handoff` and `guard` with `handoff` not lower than `guard` answers `agent-thresholds-inverted`.
- A value in the file that is not a non-negative number falls back to the factory value and is logged as a warning.

A single session is overridden through `session.updateThresholds { sessionId, handoffThreshold, guardThreshold }`: both fields are required and each takes a number or `null`, where `null` restores the definition value or the factory value. The procedure returns the updated session row (`{ session }`). Thresholds are checked at round boundaries only; operations such as `session.gates` do not affect them.

## One-shot calls

A one-shot call (`runtime.agent.runOnce`) gets the same sentence from the sessions module, through `hardLineOf` in `guard/hardLine`; that path reads the `guardThreshold` of the definition only, ignores the override on the session, and pushes no extra notice. The `guardThreshold` cell of a definition row only carries a value while this plugin is installed; without it, one-shot calls have no such check either.

## Limits

Thresholds are read per session, so the verdict needs an agent that belongs to one: an agent without a `sessionId` cannot be judged, and `app.pipelines.hooks()` should only be handed the agents of sessions (which is what the built-in assembly does). A missing session record cannot be judged either; both cases throw an error instead of passing the request.

## Relations to other modules

- [Handoff (handoff)](handoff.md): this plugin requires it, and both the threshold cells and the automatic handoff live there. For the two thresholds as a whole, see [Thresholds and handoff](../../host/guide/sessions.md).
- [Session (session)](session.md) and [Agent definitions (definitions)](definitions.md): this plugin reads the override on the session row through `app.sessions` and the threshold in the definition through `app.definitions`, the two services listed in `needs`.
- [Agent definitions](../../host/guide/settings.md): how `tokenThresholds` is validated on write.
- [Plugins](index.md): the plugin interface and the built-in plugin list.

## Related links

- [Thresholds and handoff](../../host/guide/sessions.md)
- [Handoff (handoff)](handoff.md)
- [Agent definitions](../../host/guide/settings.md)
- [Plugins](index.md)
