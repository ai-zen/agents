/**
 * 表单一域在 ACP 上的那条路：挂着的表怎么折成 `elicitation/create`、答复怎么折回 `form.answer`。
 *
 * 为什么要有这一份（issue #2）：表单在线上只以 `_form` 那一片出现，而标准 ACP 客户端按协议条款把
 * 不认识、又不带下划线的值当外来物忽略 —— 于是那张表在 ACP 驱动的回合里没有任何回话的地方，出表的
 * 那一回合就一直等着（表单没有超时，也不该有：超时等于替用户说不）。ACP v2 有这条正交的面：客户端
 * 在 `initialize` 里广告 `capabilities.elicitation.form` 之后，Agent 可以发 `elicitation/create`
 *（`{ mode: "form", sessionId, message, requestedSchema }`），回答是三态加一份 `content`，挂着的
 * 那一问可以用 `$/cancel_request` 撤回（`SendRequestOptions.cancellationSignal`）。
 *
 * 这里放的是算得出来的那一半（要不要问、怎么折、怎么答回去、问过的那几张记在哪）；一问一答的时序
 * 在 `agent.ts` —— 它手上才有连接与宿主。
 *
 * 三件事各守一条：
 * - 广告了表单能力的那条连接上，一张表折成一份 `elicitation/create`；折不出来（有形状对不上的那一种）
 *   就按「这张表这条通道带不了」回 `cancel`。发一份不合 ACP schema 的表更坏：严格的一侧会把整条请求
 *   判掉，而声明了又做不到是失信。
 * - 没广告的那条连接上没有能填它的人：这一层自己答 `{ action: "cancel" }` —— 与
 *   `plugins/mcp/McpElicitation.ts` 那句折叠是同一句（「没有能填表的人一律 cancel」），不是新立的口径。
 * - 答复原样折回去：`accept` 带内容、`decline` / `cancel` 不带。
 *
 * 不做 `requires_action` 那一档状态：我们线上那三档（`running` / `pending` / `idle`）里没有「卡在等
 * 用户」这一格，往 ACP 折一个出来就是把内核没有的事实编出去。`session/request_permission` 同理不做：
 * 本仓工具路上没有交互式批准这个概念（`definition/Permissions.ts` 是按 `tools` / `mcps` 两维的静态
 * 准入）。
 */
import type {
  ClientCapabilities,
  CreateElicitationRequest,
  CreateElicitationResponse,
  ElicitationContentValue,
  ElicitationPropertySchema,
  ElicitationSchema,
  MultiSelectItems,
} from "@agentclientprotocol/sdk/experimental/v2";

import type { FormAnswer, FormField, FormRequest, FormSchema } from "../form/types.js";
import { sessionUpdateFrameSchema } from "../session/updates.js";

/** 这一类字段的那一支（`FormField` 是四支的并，判别在 `type` 上） */
type StringField = Extract<FormField, { type: "string" }>;
type NumericField = Extract<FormField, { type: "number" | "integer" }>;
type ArrayField = Extract<FormField, { type: "array" }>;

/**
 * 客户端在 `initialize` 里广告了表单能力没有：`capabilities.elicitation.form` 那一格。
 *
 * schema 原文：`Omitted and null are equivalent and mean form support is not advertised.
 * Supplying {} explicitly advertises form support.` —— 所以判的是这一格在不在、是不是 `null`，
 * 不是它里面有没有东西。
 */
export function elicitationFormAdvertised(
  capabilities: ClientCapabilities | null | undefined,
): boolean {
  const form = capabilities?.elicitation?.form;
  return form !== undefined && form !== null;
}

/**
 * 一张挂在宿主那儿的表，在这个客户端上走哪条路。
 *
 * 两态：`ask` 是发给客户端的一问（`params` 就是那一份 `elicitation/create` 的入参）；`cancel` 是这一层
 * 自己答 `{ action: "cancel" }`，`reason` 只进日志（第几行的判断说的是「为什么这张表问不出去」）。
 */
export type FormRoute =
  | { readonly kind: "ask"; readonly params: CreateElicitationRequest }
  | { readonly kind: "cancel"; readonly reason: string };

/**
 * 一张表在这条连接上的去处。
 *
 * `sessionId` 用的是表自己那一格（`form.sessionId`，就是宿主那一段会话的 id）：这张表挂在哪一段上，
 * 它就是哪一段的题。`message` 原样带过去 —— 它在出表那一刻就按当时那种语言渲染成成品句了
 *（`form/types.ts` 文件头）。
 */
export function formRouteOf(form: FormRequest, advertised: boolean): FormRoute {
  if (!advertised) {
    return {
      kind: "cancel",
      reason: "the client advertised no form elicitation capability on this connection",
    };
  }
  const requestedSchema = elicitationSchemaOf(form.requestedSchema);
  if (requestedSchema === undefined) {
    return {
      kind: "cancel",
      reason: "the form's schema has a shape that cannot be put on the ACP wire",
    };
  }
  return {
    kind: "ask",
    params: {
      mode: "form",
      sessionId: form.sessionId,
      message: form.message,
      requestedSchema,
    },
  };
}

/**
 * 我们的 `FormSchema`（`form/types.ts`）→ ACP 的 `ElicitationSchema`；折不出来交回 `undefined`。
 *
 * 两边的形状本来就是一对一的（我们那一份照 MCP 的 `requestedSchema` 抄的，ACP 这一份也是），只有一处
 * 要换写法：单选枚举带显示名的时候，ACP 那边是 `oneOf: [{ const, title }]`，`enumNames` 这一格在它的
 * schema 上根本没有位置（见 {@link stringPropertyOf}）。
 *
 * 交回 `undefined` 的几种情形（调用方据此回 `cancel`，不发一份不合 ACP schema 的表）：长度/项数这类
 * `uint` 的格上写了个负数或者小数、整数那一支的上下限写了小数、`enumNames` 与 `enum` 的条数对不上、
 * 枚举是空数组（ACP 的 `enum` 与 `oneOf` 都是 `minItems: 1`）、`required` 点了一个没有声明的字段。
 * 这些在宿主那一侧本来就该被 `form/types.ts` 的 schema 挡住，所以它们今天是「理论上不会来」的那几格
 * —— 但一路 unchecked 带出去就是发一份坏表，代价在客户端那边才显出来。
 */
export function elicitationSchemaOf(schema: FormSchema): ElicitationSchema | undefined {
  const properties: Record<string, ElicitationPropertySchema> = {};
  for (const [name, field] of Object.entries(schema.properties)) {
    const property = elicitationPropertyOf(field);
    if (property === undefined) return undefined;
    properties[name] = property;
  }
  const required = schema.required ?? [];
  if (required.some((name) => !(name in properties))) return undefined;
  return {
    type: "object",
    properties,
    ...(required.length === 0 ? {} : { required: [...required] }),
  };
}

/** 一格：四类字段各折一份 */
function elicitationPropertyOf(field: FormField): ElicitationPropertySchema | undefined {
  switch (field.type) {
    case "string":
      return stringPropertyOf(field);
    case "number":
    case "integer":
      return numericPropertyOf(field);
    case "boolean":
      return {
        type: "boolean",
        ...labelled(field),
        ...(field.default === undefined ? {} : { default: field.default }),
      };
    case "array":
      return arrayPropertyOf(field);
  }
}

/**
 * 字符串那一格。单选枚举的两种写法在这里分岔：
 * - 没有 `enumNames`：原样给 `enum`（ACP 的「untitled single-select」）；
 * - 有 `enumNames`：折成 `oneOf: [{ const: 值, title: 显示名 }]`（它的「titled single-select」），
 *   而 `enumNames` 本身不进发出去的那一份 —— ACP 那一份 schema 上没有这一格，多带一个它不认识的格，
 *   严格的一侧就把整份表判掉。
 *
 * 只有 `enumNames` 没有 `enum` 的情形是那几个显示名没有对应的值：它们不发出去（没有可标题化的东西），
 * 这一格照一份普通字符串带过去。
 */
function stringPropertyOf(field: StringField): ElicitationPropertySchema | undefined {
  // 长度在 ACP 那边是 `uint32`（`minimum: 0`）：负数或小数带过去就是一份不合它 schema 的表
  if (!isCount(field.minLength) || !isCount(field.maxLength)) return undefined;
  const base = {
    type: "string" as const,
    ...labelled(field),
    ...(field.format === undefined ? {} : { format: field.format }),
    ...(field.minLength === undefined ? {} : { minLength: field.minLength }),
    ...(field.maxLength === undefined ? {} : { maxLength: field.maxLength }),
    ...(field.default === undefined ? {} : { default: field.default }),
  };

  const values = field.enum;
  if (values === undefined) return base;
  // ACP 的 `enum` 与 `oneOf` 都是 `minItems: 1`：一个空的候选表在那里不成立
  if (values.length === 0) return undefined;
  const names = field.enumNames;
  if (names === undefined) return { ...base, enum: [...values] };
  if (names.length !== values.length) return undefined;
  return {
    ...base,
    oneOf: values.map((value, at) => ({ const: value, title: names[at] })),
  };
}

/**
 * 数字与整数那一格。整数那一支在 ACP 那边的上下限与缺省值是 `int64`，小数带过去就是坏表；数字那一支
 * 要的是有限数（`NaN` / `Infinity` 在 JSON 里根本写不出去，`JSON.stringify` 会把它变成 `null`）。
 */
function numericPropertyOf(field: NumericField): ElicitationPropertySchema | undefined {
  const bounds = {
    ...labelled(field),
    ...(field.minimum === undefined ? {} : { minimum: field.minimum }),
    ...(field.maximum === undefined ? {} : { maximum: field.maximum }),
    ...(field.default === undefined ? {} : { default: field.default }),
  };
  if (field.type === "integer") {
    if (!isWhole(field.minimum) || !isWhole(field.maximum) || !isWhole(field.default)) {
      return undefined;
    }
    return { type: "integer", ...bounds };
  }
  if (
    !isFiniteNumber(field.minimum) ||
    !isFiniteNumber(field.maximum) ||
    !isFiniteNumber(field.default)
  ) {
    return undefined;
  }
  return { type: "number", ...bounds };
}

/**
 * 多选那一格。带显示名的写法与单选不同形：ACP 的「titled multi-select」是 `anyOf` 而且不带 `type`
 *（`TitledMultiSelectItems`），没带显示名的那一种是 `{ type: "string", enum }`
 *（`StringMultiSelectItems`）。`items.enumNames` 与单选那一处同一个道理，不进发出去的那一份。
 */
function arrayPropertyOf(field: ArrayField): ElicitationPropertySchema | undefined {
  if (!isCount(field.minItems) || !isCount(field.maxItems)) return undefined;
  const items = itemsOf(field.items);
  if (items === undefined) return undefined;
  return {
    type: "array",
    ...labelled(field),
    items,
    ...(field.default === undefined ? {} : { default: [...field.default] }),
    ...(field.minItems === undefined ? {} : { minItems: field.minItems }),
    ...(field.maxItems === undefined ? {} : { maxItems: field.maxItems }),
  };
}

/** 多选那一格的候选项：`enum` 或 `anyOf` 两支之一 */
function itemsOf(items: {
  enum: readonly string[];
  enumNames?: readonly string[];
}): MultiSelectItems | undefined {
  const values = items.enum;
  if (values.length === 0) return undefined;
  const names = items.enumNames;
  if (names === undefined) return { type: "string", enum: [...values] };
  if (names.length !== values.length) return undefined;
  return { anyOf: values.map((value, at) => ({ const: value, title: names[at] })) };
}

/** 一格上的那两句人话：没写就不带这一格（我们这一侧的可选格与 ACP 的 `string | null` 对得上） */
function labelled(field: { title?: string; description?: string }): {
  title?: string;
  description?: string;
} {
  return {
    ...(field.title === undefined ? {} : { title: field.title }),
    ...(field.description === undefined ? {} : { description: field.description }),
  };
}

/** 长度、项数这类计数格：没写是「这一格不存在」，写了就得是一个非负整数（ACP 那边是 `uint32`/`uint64`） */
function isCount(value: number | undefined): boolean {
  return value === undefined || (Number.isInteger(value) && value >= 0);
}

/** 整数那一支的上下限与缺省值：没写，或者写的是整数 */
function isWhole(value: number | undefined): boolean {
  return value === undefined || Number.isInteger(value);
}

/** 数字那一支的上下限与缺省值：没写，或者写的是有限数 */
function isFiniteNumber(value: number | undefined): boolean {
  return value === undefined || Number.isFinite(value);
}

/**
 * 客户端那一份答复 → 交给宿主 `form.answer` 的那一份；带不回去的那一份交回 `undefined`。
 *
 * 三态原样对过去：`accept` 带上 `content`、`decline` 与 `cancel` 不带（`form/types.ts` 的
 * `formAnswerSchema` 就是这个形状）。认不出来的那一支是 ACP 给自定义 / 将来留的（`_` 开头的实现位与
 * 尚未定义的变体），它 schema 上的原文是 `MUST handle it as cancel`，这里也照 `cancel` 折。
 *
 * `content` 那一格先过一遍：ACP 的 `ElicitationContentValue` 是字符串 / 数字 / 布尔 / 字符串数组，
 * 但它的 schema 上还留着一条「别的 JSON 值」（给将来的自定义字段类型用）。带别的东西的一份交回
 * `undefined`，调用方按「这一份答复带不回去」处置 —— 与 `McpElicitation` 那一处的 `elicitContentOf`
 * 同一个折法：不发一份少了字段的 `accept`（那在宿主那边是一句 `form-answer-invalid`，而表还挂着）。
 */
export function formAnswerOf(response: CreateElicitationResponse): FormAnswer | undefined {
  if (response.action === "accept") {
    // `content` 省略与 `null` 同义（schema 那一句）：都是「用户交了一份空内容」
    const content = contentOf(response.content);
    return content === undefined ? undefined : { action: "accept", content };
  }
  return { action: response.action === "decline" ? "decline" : "cancel" };
}

/**
 * 线上那一份内容：四类值收下来，别的这份交回 `undefined`。
 *
 * 收的是 `unknown` 而不是 ACP 的那个类型：`CreateElicitationResponse` 上认不出来的那一支
 * （`action: string` 的自定义 / 将来变体）什么都可能带在这格上，它不保证是一个对象。
 */
function contentOf(raw: unknown): Record<string, ElicitationContentValue> | undefined {
  // 省略与 `null` 同义（schema 那一句）：用户按了确定、什么都没填
  if (raw === null || raw === undefined) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const content: Record<string, ElicitationContentValue> = {};
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      content[name] = value;
      continue;
    }
    if (Array.isArray(value) && value.every((one) => typeof one === "string")) {
      content[name] = [...(value as string[])];
      continue;
    }
    return undefined;
  }
  return content;
}

/**
 * 一帧里读出来的那一片 `_form`：不是它、是它但读不动、读出来了。
 *
 * 为什么要分「读不动」这一种：`_form` 是整份挂着的那几张，这一片读不出来就等于这一张表在这条连接上
 * 没有着落（回合会一直等），而那样的一件事只在 stderr 上说得清楚 —— 认不出来的时候跟别的片一样默默
 * 放过，就什么痕迹都没有。
 */
export type FormFrame =
  | { readonly kind: "other" }
  | { readonly kind: "broken"; readonly why: string }
  | {
      readonly kind: "shown";
      readonly sessionId: string;
      readonly forms: readonly FormRequest[];
    };

/**
 * 这一帧是不是 `_form` 那一片，是的话那几张表是什么形状。
 *
 * 判据走 `session/updates.ts` 的 `sessionUpdateFrameSchema`（那一片的形状只有那一处），不在这里另抄
 * 一份字段清单。别的片先花一次便宜的比较就放过去 —— 一帧一片是这一层的常态，整条流上每一片都做一次
 * 全量 schema 校验是白付的钱。
 */
export function formFrameOf(frame: unknown): FormFrame {
  if (typeof frame !== "object" || frame === null) return { kind: "other" };
  const update = (frame as Record<string, unknown>)["update"];
  if (typeof update !== "object" || update === null) return { kind: "other" };
  if ((update as Record<string, unknown>)["sessionUpdate"] !== "_form") return { kind: "other" };

  const parsed = sessionUpdateFrameSchema.safeParse(frame);
  if (!parsed.success) {
    return { kind: "broken", why: parsed.error.issues.map((one) => one.message).join("; ") };
  }
  const read = parsed.data.update;
  if (read.sessionUpdate !== "_form") {
    return { kind: "broken", why: "the frame parsed as something other than a form update" };
  }
  return { kind: "shown", sessionId: parsed.data.sessionId, forms: read.forms };
}

/**
 * 这一条连接上已经问出去的那几张表：会话 id → 表单 id → 那一问的中止器。
 *
 * 为什么要记着「问过了」：`_form` 那一片是整份挂着的那几张（`session/updates.ts`），同一张表会随每一次
 * 变化重发，每重发一次都要过一遍这一处 —— 没有这本账，同一张表会再问第二个 `elicitation/create`，
 * 客户端那边弹出第二张一样的表来（我们的登记表一段会话同时只挂一张，但帧会来很多次）。
 *
 * 中止器为什么跟着表单一起记：那一张表在等答复的时候没了（别处答了，或者会话被关被删），挂在客户端
 * 那一侧的请求还等着 —— 撤它靠 `SendRequestOptions.cancellationSignal`，SDK 见到那个信号就给对端发
 * 一条 `$/cancel_request`（`dist/core/jsonrpc.js` 的 `prepareRequest`）。没有东西按住它，那一问会
 * 一直挂在客户端那边，这一层也一直记着它。
 *
 * 答复到了之后这一条还在册（只是它的中止器再中止也没人听：答复一到，SDK 就把那个监听摘了，
 * `prepareRequest` 里的 `cleanup`）。它在下一次 `retain` 里跟着表单一起被忘掉 —— 那时宿主那一侧的
 * 表已经不在挂着的那几张里了。
 */
export class FormAsks {
  private readonly asked = new Map<string, Map<string, AbortController>>();

  /**
   * 这一张要问出去了：记下它、交回它的中止器。这一张已经在册就交回 `undefined` —— 这一片是对它的重发。
   */
  claim(sessionId: string, formId: string): AbortController | undefined {
    const forms = this.asked.get(sessionId) ?? new Map<string, AbortController>();
    if (forms.has(formId)) return undefined;
    const controller = new AbortController();
    forms.set(formId, controller);
    this.asked.set(sessionId, forms);
    return controller;
  }

  /**
   * 这一片 `_form` 里挂着的那几张：手上记着、而这一片里已经没有的，中止并忘掉。
   *
   * 表单的去处只有两条 —— 被答了、那一段没了（`form/registry.ts` 文件头第 4 条）—— 两条在这一处
   * 都落到「它不在这一片里了」上：`answer` 那一条会推一片新的整份，答过的就不在里面了。
   */
  retain(sessionId: string, hanging: readonly string[]): void {
    const forms = this.asked.get(sessionId);
    if (forms === undefined) return;
    for (const [formId, controller] of forms) {
      if (hanging.includes(formId)) continue;
      controller.abort();
      forms.delete(formId);
    }
    if (forms.size === 0) this.asked.delete(sessionId);
  }

  /**
   * 这一段会话收场了（流没了、退了订、会话被关）：挂在它上面的那几问一并中止、忘掉，一张表都不留在
   * 这一层的表里。这一段之后再挂回来时，新的一帧 `_form` 会把它重新问一遍。
   */
  forget(sessionId: string): void {
    this.retain(sessionId, []);
  }

  /** 这一条连接关了（对端走了、stdin 结束了）：所有会话一起收掉 */
  clear(): void {
    for (const sessionId of [...this.asked.keys()]) this.forget(sessionId);
  }
}
