/**
 * 表单 = 一张表。形状照旧版（`reference/agents/packages/host/src/modules/form/types.ts:1-97`），那一份又是
 * 照 MCP elicitation 的 `requestedSchema` 抄的（spec 2026-07-28）：扁平对象，属性只能是字符串/数字/
 * 布尔/单选枚举，数组只允许「多选枚举」，没有嵌套对象。
 *
 * ## 为什么不用「一句话 + 若干候选」
 *
 * 候选列表只能表达单选，而同一个机制还要接外部服务器发来的 elicitation —— 那边要的是「几个字段
 * 一起问」。两套形状并存的话，面板、事件、无线协议各要写两遍，而两边说的是同一件事。所以这一格
 * 只有一种形状，宿主自己的表单（交接三选一）也写成「一个单选枚举字段」
 * （`handoff/Ask.ts` 那张表的 `properties.mode`）。
 *
 * 作答是三态，与 spec 一致：`accept` 带数据、`decline` 是显式拒绝、`cancel` 是关掉没作答
 * （Esc / Ctrl+C）。「关掉等于哪个值」不由表单自己声明 —— 那是消费者的事：交接那一处拿到
 * `cancel` 就当「不交接」（`reference/agents/packages/host/src/modules/handoff/service.ts:38-42`
 * 的 `handoffModeOf`：不是 `accept` 一律折成 `no`），而外部服务器拿到 `cancel` 就照 spec 回它一个
 * `cancel`。
 *
 * 表单只活在内存里（没有库表、不落库，见 `form/registry.ts`）：产生它的那一刻是哪一种语言，它就
 * 一直是用那一种语言写的 —— `message` 与 `enumNames` 都是当时渲染好的成品句子。
 *
 * 形状为什么在这里是 zod：旧版这一份是纯类型，线上那一份另抄在 `modules/api/form.ts:17-31`，两处
 * 都得跟着改。本仓的规矩是「形状只有一处、由 schema 派生出类型」（同 `notice/records.ts`），于是
 * `form.list` / `form.answer` 的出参与 `session.update` 的 `_form` 那一片读的都是这一份。
 */
import { z } from "zod";

/**
 * 一格：类型判别在 `type` 上。四种形状各自能带的装饰照 spec 的子集，多一个字段就是客户端要多画
 * 一态（`reference/cli/src/tui/screens/form-fields.ts` 就是照这几格画表的）。
 *
 * 这里会出什么错：`format` 放开成任意字符串 —— 面板只认 `email` / `uri` / `date` / `date-time`
 * 这四个，第五个值在界面上什么校验都不做，而形参上它看起来是有校验的。
 */
const stringFieldSchema = z.object({
  type: z.literal("string"),
  title: z.string().optional(),
  description: z.string().optional(),
  default: z.string().optional(),
  /** 只认 spec 列出的这四个；别的格式面板不负责校验 */
  format: z.enum(["email", "uri", "date", "date-time"]).optional(),
  minLength: z.number().optional(),
  maxLength: z.number().optional(),
  /** 单选枚举：给了它就只能是这几个值之一 */
  enum: z.array(z.string()).readonly().optional(),
  /** 与 `enum` 一一对应的显示名；缺了就用值本身 */
  enumNames: z.array(z.string()).readonly().optional(),
});

/**
 * 数字与整数合成一格：两者的装饰（上下限）一模一样，判别只落在 `type` 那个字面量上 ——
 * 拆成两格是同一份形状抄两遍，改一处忘一处的代价落在「最小值只对 number 生效」。
 */
const numericFieldSchema = z.object({
  type: z.enum(["number", "integer"]),
  title: z.string().optional(),
  description: z.string().optional(),
  default: z.number().optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
});

const booleanFieldSchema = z.object({
  type: z.literal("boolean"),
  title: z.string().optional(),
  description: z.string().optional(),
  default: z.boolean().optional(),
});

/** 多选枚举：spec 里唯一允许的数组形状（普通数组没有 `items.enum`） */
const arrayFieldSchema = z.object({
  type: z.literal("array"),
  title: z.string().optional(),
  description: z.string().optional(),
  items: z.object({
    type: z.literal("string"),
    enum: z.array(z.string()).readonly(),
    enumNames: z.array(z.string()).readonly().optional(),
  }),
  default: z.array(z.string()).readonly().optional(),
  minItems: z.number().optional(),
  maxItems: z.number().optional(),
});

/**
 * 一格。不用 `z.discriminatedUnion("type", ...)`：数字与整数共用一份形状（上面那一格），而判别联合
 * 要求每一支的字面量互不相同 —— 那会逼着把那一格拆成两份，正是上一条注释想避免的事。
 */
export const formFieldSchema = z.union([
  stringFieldSchema,
  numericFieldSchema,
  booleanFieldSchema,
  arrayFieldSchema,
]);

/** 一份表单要问的那张表：扁平对象，`required` 是必须填的字段名 */
export const formSchemaSchema = z.object({
  type: z.literal("object"),
  properties: z.record(z.string(), formFieldSchema),
  required: z.array(z.string()).readonly().optional(),
});

/** 作答的三种去处（与 MCP 的 `action` 一一对应） */
export const formActionSchema = z.enum(["accept", "decline", "cancel"]);

/**
 * 一次作答：`accept` 才带 `content`，另两种它没有意义（登记表那一侧会把给了的内容丢掉，
 * 见 `form/registry.ts` 的 `normalize`）。
 *
 * `content` 的值收成 `unknown` 而不是四格的联合：真正判形状的是这张表自己（`requestedSchema`），
 * 在这一层再收窄一次就有两处判据，两处迟早对不上。
 */
export const formAnswerSchema = z.object({
  action: formActionSchema,
  content: z.record(z.string(), z.unknown()).optional(),
});

/**
 * 一份挂着、等待作答的表单。
 *
 * `id` 与 `createdAt` 由登记表当场给（`form/registry.ts` 的 `create`），其余由调用方给。
 */
export const formRequestSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  /** 标题句：产生时按当前语言渲染好的成品句 */
  message: z.string(),
  requestedSchema: formSchemaSchema,
  /**
   * 挡住这段会话继续跑，缺省就是挡（宿主自己的行为，MCP 那边没有这一格）。
   * 今天没有任何一处按它按住投递：交接那张表给的是 `false`，而「按不按发送」由客户端拿着这一格
   * 自己决定（旧版 `reference/.../modules/handoff/service.ts:579-583` 的同一句）。
   */
  blocking: z.boolean(),
  /**
   * 面板上画哪几个按钮；不给就是三个都画。
   *
   * 纯呈现：它不改变这份表单接受哪些答复（三态恒在），只说屏幕上有哪几行可按的按钮。
   * 交接那张表单给空数组 —— 一格枚举里回车就是同意、Esc 就是关掉，多画一行只是噪声
   * （旧版 `reference/.../modules/handoff/service.ts:614-616`）。
   */
  buttons: z.array(formActionSchema).readonly().optional(),
  createdAt: z.number(),
});

export type FormField = z.infer<typeof formFieldSchema>;
export type FormSchema = z.infer<typeof formSchemaSchema>;
export type FormAction = z.infer<typeof formActionSchema>;
export type FormAnswer = z.infer<typeof formAnswerSchema>;
export type FormRequest = z.infer<typeof formRequestSchema>;

/**
 * 出一份表单要的事实：`id` 与时间由 `ask` 当场给，调用方给的是内容。
 * `blocking` 不给就是挡着（`FormRequest.blocking`）。
 */
export interface AskInput {
  readonly sessionId: string;
  readonly message: string;
  readonly requestedSchema: FormSchema;
  readonly blocking?: boolean;
  readonly buttons?: readonly FormAction[];
}
