# 表单插件（form）

`form` 插件提供 `app.forms`：向会话挂出一个等待人工答复的表单，并把答复交还给提出方；同时挂出 `form.list`、`form.pending` 与 `form.answer`。它预装于 `App`；MCP 的 elicitation、交接方式的选择与 ACP 的编辑器交互都通过该服务提问。

## 提供内容

| 项 | 内容 |
|---|---|
| 导出 | 包根导出 `FormPlugin`、`Forms`、`formRoutes`、`formAnswerSchema`、`formRequestSchema` 与类型 `AskedForm`、`AskInput`、`FormAction`、`FormAnswer`、`FormField`、`FormRequest`、`FormSchema`；插件目录内另导出 `formFieldSchema`、`formSchemaSchema` 与类型 `FormDeps` |
| 插件 id | `form` |
| 服务字段 | `app.forms`（`Forms`） |
| 路由 | `form.list`、`form.pending`、`form.answer`（`formRoutes`） |
| 事件 | `form.requested`、`form.answered` |
| 设置项、库表 | 无；表单只存在于内存中 |

`install` 创建 `Forms` 实例，挂到 `app.forms`，并把 `formRoutes` 加入 `app.routes`。

## 表单与答复的结构

表单结构（`FormSchema`）为 JSON Schema 的子集：`type: "object"`，带 `properties` 与可选的 `required`。字段类型与可用的约束：

| `type` | 约束 |
|---|---|
| `string` | `format`（`email` / `uri` / `date` / `date-time`）、`minLength`、`maxLength`、`enum`、`enumNames` |
| `number` / `integer` | `minimum`、`maximum` |
| `boolean` | 无 |
| `array` | `items` 为枚举字符串（可带 `enumNames`），另有 `minItems`、`maxItems` |

每个字段都可带 `title`、`description` 与 `default`。

表单请求（`FormRequest`）的字段：`id`、`session_id`、`message`、`requestedSchema`、`blocking`（默认 `true`；宿主不读取该字段，等待答复与否取决于提出方是否等待 `answer`）、`buttons`（可选，取值为 `accept` / `decline` / `cancel`，重复项自动去重）、`created_at`。

答复（`FormAnswer`）为 `{ action, content? }`。

## 服务方法

| 方法 | 作用 |
|---|---|
| `askAwaitable(input)` | 挂出表单，返回 `{ request, created, answer }`；该会话已有表单时沿用既有表单，`created` 为 `false` 且 `answer` 立即以 `undefined` 结束 |
| `list(session_id)` | 该会话上等待答复的表单；没有时为空数组 |
| `pending()` | 全部会话上正在等待答复的表单（每张表单带 `session_id`），供客户端汇总待办 |
| `get(id)` | 按 id 取表单请求 |
| `answer(id, answer)` | 校验并交还答复，返回该表单请求；没有该 id 时返回 `form-missing` |
| `forget(session_id)` | 丢弃该会话等待答复的表单，并以 `undefined` 结束等待 |

一个会话同一时刻只有一个表单在等待答复。`answer` 返回的 Promise 在表单被答复时以标准化后的答复结束，在表单被 `forget` 丢弃时以 `undefined` 结束。

## 答复校验

`action` 为 `accept` 时校验 `content`，不符合时返回 `form-answer-invalid`：

- `required` 中的字段缺失（`missing field {name}`）；
- `content` 中出现 `properties` 之外的字段（`the form has no field named {name}`）；
- 取值与字段类型或约束不符（例如 `must be a string`、`too short`、`too long`、`not one of the allowed values`、`below the minimum`、`above the maximum`、`must be an integer`、`must be a boolean`、`must be an array`）。

错误文案形如 `The answer to form "{form_id}" does not satisfy the form: {reason}`。`action` 为 `decline` 或 `cancel` 时不校验 `content`，答复只保留 `action`。

## 过程与推送

`form.list { session_id }` 返回该会话的 `{ forms }`，`form.pending`（无参数）返回全部会话上等待答复的 `{ forms }`，`form.answer { form_id, answer }` 返回 `{ form }`。

表单挂出与答复都会作为会话更新推送给订阅 `session.update` 的客户端（`sessionUpdate` 为 `_form`，`forms` 为该会话当前的表单），并发出事件 `form.requested`（`session_id`、`request`）与 `form.answered`（`session_id`、`form_id`、`answer`）。

## 与其他模块的关系

- MCP 的 elicitation 请求通过本插件向会话提问，答复回填 MCP 服务器，见 [MCP](../../host/guide/capabilities.md)。
- 交接在选择交接方式时挂出表单，见[阈值与交接](../../host/guide/sessions.md)。
- ACP 把表单呈现给编辑器，编辑器的答复通过 `app.forms.answer` 交还，见 [ACP](../../host/guide/acp.md)。
- 会话删除时丢弃该会话等待答复的表单：`app.forms.forget` 在 `form` 服务存在时被调用。

## 卸载

插件未定义 `uninstall`：`app.unuse("form")` 与 `app.stop()` 移除 `form.*` 路由与 `app.forms` 字段，等待中的表单随之消失。内置插件没有通过 `requires` 依赖本插件，因此卸载不会被拒绝；使用 `app.forms` 的插件在卸载后调用该服务会失败。

## 相关链接

- [插件](index.md)：插件接口与装配顺序
- [会话](../../host/guide/sessions.md)：`_form` 更新与 `session.delete`
- [阈值与交接](../../host/guide/sessions.md)：交接方式的选择
- [MCP](../../host/guide/capabilities.md)：elicitation 与表单
- [ACP](../../host/guide/acp.md)：编辑器中的表单交互
- [插件文案](i18n.md)：答复校验与表单相关文案的译文
