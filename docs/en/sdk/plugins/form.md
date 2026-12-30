# Form plugin (form)

The `form` plugin provides `app.forms`: it puts a form that waits for a human answer on a session and hands the answer back to whoever asked, and it mounts the `form.list`, `form.pending` and `form.answer` procedures. It is preinstalled on `App`; MCP elicitation, the handoff mode question and the ACP editor interaction all ask through this service.

## What it provides

| Item | Content |
|---|---|
| Exports | `FormPlugin`, `Forms`, `formRoutes`, `formAnswerSchema`, `formRequestSchema` and the types `AskedForm`, `AskInput`, `FormAction`, `FormAnswer`, `FormField`, `FormRequest`, `FormSchema` from the package root; the plugin directory also exports `formFieldSchema`, `formSchemaSchema` and the type `FormDeps` |
| Plugin id | `form` |
| Service field | `app.forms` (`Forms`) |
| Routes | `form.list`, `form.pending`, `form.answer` (`formRoutes`) |
| Events | `form.requested`, `form.answered` |
| Settings, tables | none; forms exist in memory only |

`install` creates the `Forms` instance, puts it on `app.forms` and adds `formRoutes` to `app.routes`.

## Forms and answers

A form schema (`FormSchema`) is a subset of JSON Schema: `type: "object"` with `properties` and an optional `required`. Field types and their constraints:

| `type` | Constraints |
|---|---|
| `string` | `format` (`email` / `uri` / `date` / `date-time`), `minLength`, `maxLength`, `enum`, `enumNames` |
| `number` / `integer` | `minimum`, `maximum` |
| `boolean` | none |
| `array` | `items` is an enum of strings (optional `enumNames`), plus `minItems` and `maxItems` |

Every field may carry `title`, `description` and `default`.

Fields of a form request (`FormRequest`): `id`, `session_id`, `message`, `requestedSchema`, `blocking` (defaults to `true`; the host does not read it — the caller decides whether to wait for `answer`), `buttons` (optional, values `accept` / `decline` / `cancel`, duplicates removed), `created_at`.

An answer (`FormAnswer`) is `{ action, content? }`.

## Service methods

| Method | Effect |
|---|---|
| `askAwaitable(input)` | Puts a form in place and returns `{ request, created, answer }`; when the session already has a form, that form is kept, `created` is `false` and `answer` settles at once with `undefined` |
| `list(session_id)` | The form waiting on that session; an empty array when there is none |
| `pending()` | Every form waiting for an answer across all sessions (each carries its `session_id`), for clients that aggregate what needs a human |
| `get(id)` | Looks up a form request by id |
| `answer(id, answer)` | Checks the answer and hands it back, returning the form request; an unknown id answers `form-missing` |
| `forget(session_id)` | Drops the form waiting on that session and settles the wait with `undefined` |

A session has at most one form waiting at a time. The promise returned by `answer` settles with the normalised answer when the form is answered, and with `undefined` when the form is dropped by `forget`.

## Checking answers

When `action` is `accept`, `content` is checked and any mismatch answers `form-answer-invalid`:

- a field listed in `required` is missing (`缺少字段 {name}`);
- `content` holds a field that is not in `properties` (`表单中没有字段 {name}`);
- a value does not fit the field type or its constraints (for example `应为字符串`, `长度不足`, `超过长度上限`, `不在候选值中`, `小于最小值`, `大于最大值`, `应为整数`, `应为布尔值`, `应为数组`).

The message reads `The answer to form "{form_id}" does not satisfy the form: {reason}`. The reason fragments listed above have no entries in `en.ts`, so an English host prints them as they are. When `action` is `decline` or `cancel`, `content` is not checked and the answer keeps `action` only.

## Procedures and updates

`form.list { session_id }` answers that session's `{ forms }`, `form.pending` (no input) answers every form waiting for an answer across all sessions as `{ forms }`, and `form.answer { form_id, answer }` answers `{ form }`.

Both asking and answering are sent to clients subscribed to `session.update` (with `sessionUpdate` equal to `_form` and `forms` holding the session's current forms), and the events `form.requested` (`session_id`, `request`) and `form.answered` (`session_id`, `form_id`, `answer`) are emitted.

## Relation to other modules

- MCP elicitation requests ask the session through this plugin and return the answer to the MCP server, see [MCP](../../host/guide/capabilities.md).
- The handoff mode question is a form, see [Thresholds and handoff](../../host/guide/sessions.md).
- ACP presents forms to the editor, whose answer is handed back through `app.forms.answer`, see [ACP](../../host/guide/acp.md).
- Deleting a session drops the form waiting on it: `app.forms.forget` is called when the `form` service is present.

## Uninstalling

The plugin has no `uninstall`: `app.unuse("form")` and `app.stop()` remove the `form.*` routes and the `app.forms` field, and any waiting form disappears with them. No built-in plugin depends on this one through `requires`, so uninstalling is not refused; plugins that call `app.forms` fail once the service is gone.

## Related pages

- [Plugins](index.md): the plugin interface and assembly order
- [Sessions](../../host/guide/sessions.md): the `_form` update and `session.delete`
- [Thresholds and handoff](../../host/guide/sessions.md): choosing the handoff mode
- [MCP](../../host/guide/capabilities.md): elicitation and forms
- [ACP](../../host/guide/acp.md): form interaction in the editor
- [Plugin text](i18n.md): translations of the messages quoted above
