# Context and models

This page explains how a session's model is chosen, how thinking levels work, and what a session's history contains.

## Three-level model resolution

| Order | Source |
|---|---|
| 1 | `modelId` on the session record |
| 2 | `modelId` on the agent definition |
| 3 | `defaultModel` in settings (read with workspace scope) |

When no level resolves, the host returns `model-missing` and names the missing level. The model must exist in the catalog and its endpoint must have a `baseUrl`, otherwise `model-missing` is returned as well; a `family` unsupported in this version returns `model-family-unsupported`. See [Model catalog](../settings/models.md) for the catalog itself.

## Thinking levels

`thinkingLevel` is a field of the session record; the kernel accepts `off`, `minimal`, `low`, `medium`, `high`, `xhigh` and `max`. The thinking level is taken in this order of precedence: the session's `thinkingLevel`, then the agent definition's `modelParams.reasoningLevel`, then the model's `defaultParams.reasoningLevel` (the model's own default). In other words, when the session does not set the field, the default thinking level from the agent definition applies; when the definition does not configure one either, the model's own default applies. A value stored in the record that the kernel does not accept is not used: the host logs a warning and sends the request as if no thinking level were set. `session.setModel` checks the value against the levels the model declares, so a level the model does not declare answers `thinking-level-invalid`, and a model that declares no level at all answers `thinking-level-unavailable`.

```
session.setModel { sessionId, modelId?, thinkingLevel? }   // `level` is the old name of thinkingLevel and is accepted
```

When a model has its own `reasoningLevels` list (most factory models do), the client uses it to decide which levels to offer.

## Session history

The beginning of a session's history is fixed when the session is created; afterwards it only grows at the end:

1. A copy of `messages` from the agent definition (usually one `system` message);
2. For root sessions (`lineage` is `null`), a **memory** message: `<data root>/v2/memory/memory.md` is read and injected as a hidden system message with the source label `记忆`. A file longer than 4096 characters is cut to its first 4096 characters with a note about the truncation; when the file is absent, a short note explains where the memory lives and how to edit it. The message also tells the model that changes to the memory take effect in sessions created afterwards, not in the current one;
3. When the caller supplies a `systemPrompt`, one more hidden message.

After that the history only changes at the end: the prefix stays untouched so the provider keeps hitting its prefix cache. Memory is read once at session creation, not on every request; to switch memory, create a session or run a handoff (handoff reads the memory again).

When an agent definition is edited, the host sends a notice (`definition-reloaded`) to the live sessions under that definition and restarts them with the new definition: the running turn is interrupted and queued messages are kept; **the new prompt only applies to sessions created afterwards**, while the current session keeps its prompt. The restart does not break the session's update stream: `session.update` emits an extra `_session` frame (`alive: true`) and updates of the new session continue on the same stream.
