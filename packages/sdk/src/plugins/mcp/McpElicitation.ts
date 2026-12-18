/**
 * MCP elicitation：服务器在一次调用中途反过来问人，答案折回它那一条 `elicitation/create`。
 *
 * 为什么要有这一份：服务器发回来的那条请求里没有「这是哪一段会话的哪一次调用」—— 它只知道有一台
 * 服务器要问人。而 MCP 连接是按「目录 + 服务器」共享的（`McpConnections.ts` 文件头第 1 条：一个
 * 目录下所有会话共用同一条连接），于是「问哪一段会话」只能靠记账：`call_mcp_tool` 在真正发请求之前
 * 把这次调用的 `sessionId` 压进这本账、回来时弹出（{@link withElicitationSession}），处理器按栈顶
 * 取出那一段（{@link currentElicitationSession}）。任务那一侧不走这本账：`withTasks()` 的
 * `onInputRequest` 把 `applicationContext` 原样带回来，任务跑多久都还在（{@link McpElicitationPort}）。
 *
 * 服务器发来的 `requestedSchema` 转成宿主那一张表（`form/types.ts` 的七种字段）。形状本来就是照
 * MCP 抄的，所以这一趟只做「谁对应谁」，不另立第二套形状（`ACCEPTANCE.md` 5.11）。
 *
 * 三态各归各的来处，这是这一份最要紧的一条 —— `accept` / `decline` 只可能来自有人在面板上按了键；
 * 没有能填表的人一律 `cancel`：一次性执行体（手上没有会话）、会话已经没了、这一段上已经挂着另一张
 * 表、服务器这份 schema 画不成一张能答的表，都是「没人做决定」。「有人说不」是另一件事：把它折成
 * `cancel` 就是替服务器猜「再问一次也许就成了」，反过来折则是替用户表态（`ACCEPTANCE.md` 5.9 / 5.10）。
 *
 * 从不做什么：不替用户答（拿一份 `{}` 去顶，服务器会当成真收到了一份填答）；不把这张表挂到别的
 * 会话上；不把服务器的题持久化 —— 表活在内存里，会话没了跟着没（`form/registry.ts` 的 `forget`，
 * 那一刻等答复的这一句解出 `undefined`，这里据此回 `cancel`）。
 *
 * 只接 `form` 那一档。`url` 那一档要「显示域名、征得同意、打开浏览器」，本仓没有那个交互面：能力
 * 声明里只写 `form`，服务器真发 `url` 就回 `cancel`（声明了又做不到是失信）。
 */

import type { App } from "../../app/App.js";
import type { FormField, FormSchema } from "../../modules/form/types.js";

/** 一次作答的三种去处，与 MCP 的 `action` 一一对应；只有 `accept` 带内容 */
export type ElicitAnswer =
  | { readonly action: "accept"; readonly content: Record<string, ElicitContentValue> }
  | { readonly action: "decline" }
  | { readonly action: "cancel" };

/**
 * 内容里的一格：`ElicitResult.content` 在线上只有这四种值。
 *
 * 收得比登记表那一侧的 `unknown` 窄：交回服务器的那一份必须正好是这四种，在边界上再收窄一次，
 * 比事后发现一个对象被序列化了进去强。
 */
export type ElicitContentValue = string | number | boolean | string[];

/**
 * 任务桥那一格要的问表口（`McpTaskBridge` 的 `onInputRequest`）。
 *
 * `sessionId` 不在请求载荷里：它由发起那次工具调用时写进 `applicationContext` 的这一格带过来。
 * 不复用按客户端记的那本栈 —— 任务可能跑很久，等服务器要输入时栈顶早就换成别的调用了。
 */
export type McpElicitationPort = (
  sessionId: string | undefined,
  params: unknown,
) => Promise<ElicitAnswer>;

/**
 * 这本账：一个客户端上正在飞的那几次调用各自属于哪一段会话（栈顶是最近压进去的那一格）。
 *
 * 压栈而不是覆盖：同一次调用里可能来第二张表（服务器问完一格接着问），弹栈只弹自己那一格 ——
 * 覆盖会把外层那一格丢掉，下一个请求就不知道该挂到哪一段会话上了。
 *
 * 键是这个进程里的 client 对象，`WeakMap` 让它随连接一起没了：连接断了、空闲超时收走了，账不会
 * 留一份指着一段已经不存在的调用。
 */
const inFlight = new WeakMap<object, (string | undefined)[]>();

/**
 * 在这次调用的范围内把「哪一段会话」绑到那个客户端上。
 *
 * `sessionId` 是 `undefined` 时也压一格（不是一个什么都不做的空转）：同一台服务器上可能同时飞着
 * 另一段会话的调用，那一格在栈顶时，这一次一次性调用要来的表会被记到它头上 —— 于是凭空有一张表挂到
 * 别人的会话上，而这一段其实没有人能填。
 */
export async function withElicitationSession<T>(
  client: object | undefined,
  sessionId: string | undefined,
  run: () => Promise<T>,
): Promise<T> {
  if (client === undefined) return await run();

  const stack = inFlight.get(client) ?? [];
  inFlight.set(client, stack);
  stack.push(sessionId);
  try {
    return await run();
  } finally {
    stack.pop();
  }
}

/**
 * 这个客户端此刻在飞的那一次属于哪一段会话；没有人在飞就是 `undefined`（那也是「没有人能填表」，
 * 与「这一段已经没了」在处理器那一侧是同一条路）。
 */
export function currentElicitationSession(client: object): string | undefined {
  return inFlight.get(client)?.at(-1);
}

/** 这一份要的那三格：表挂在会话上（`forms`）、会话还在不在（`sessions`）、问不成的那几句（`log`） */
export type McpElicitationDeps = Pick<App, "forms" | "sessions" | "log">;

export class McpElicitation {
  constructor(private readonly app: McpElicitationDeps) {}

  /**
   * 服务器要一张表：挂到 `sessionId` 那一段会话上，等一个人答，按三态交回去。
   *
   * 这条调用是**阻塞**的 —— 工具跑在那段会话里、模型在等它的结果，所以这里 `await` 那张表，
   * 回来就是答案。`await` 不会没有尽头：会话被删、表被 `forget` 掉，两件事都会让等着的那一句
   * 解出 `undefined`（`form/registry.ts` 的 `forget`）。问之前另判一次会话还在不在：往一段已经
   * 没有的会话上出表，那一张就永远不会有人答（`forget` 早就跑过了，不会再跑第二遍）。
   *
   * `server` 只进日志：这几句说的是「哪一台服务器问的那张表没问成、为什么」。
   */
  async answer(
    sessionId: string | undefined,
    params: unknown,
    server: string,
  ): Promise<ElicitAnswer> {
    if (sessionId === undefined) {
      return this.cancel(`"${server}" asked for a form while no session was behind that call`);
    }
    if (this.app.sessions.get(sessionId) === undefined) {
      return this.cancel(`"${server}" asked for a form on a session that is not live any more`);
    }
    if (!isRecord(params)) {
      return this.cancel(`"${server}" sent a form request with no parameters`);
    }
    // `url` 那一档本仓没有声明（见文件头）：真收到就按「没人填」回，不去开一个浏览器
    if (params.mode === "url") {
      return this.cancel(`"${server}" asked for a url form, which this host does not declare`);
    }

    const message = typeof params.message === "string" ? params.message : "";
    const requestedSchema = formSchemaOf(params.requestedSchema);
    if (message === "" || requestedSchema === undefined) {
      return this.cancel(`"${server}" asked for a form this host cannot render`);
    }

    const asked = this.app.forms.askAwaitable({
      sessionId,
      message,
      requestedSchema,
      // 那张表挡着这一段会话：工具在等它、模型在等工具结果，答完这一趟才往前走
      blocking: true,
    });
    // 一段会话同时只挂一张表（`form/registry.ts` 文件头第 2 条）：这一段上挂着别的那一张，
    // 交上来的答复答的是别人问的那张表的内容，不能拿它当这一张的答案
    if (!asked.created) {
      return this.cancel(
        `"${server}" asked for a form while another one is already hanging on that session`,
      );
    }

    const answer = await asked.answer;
    if (answer === undefined) {
      return this.cancel(`the form "${server}" asked for was gone before anyone answered it`);
    }
    if (answer.action !== "accept") {
      // 用户明确拒绝、或者关掉没作答：两种都是有人做过的决定，原样交回去
      return { action: answer.action };
    }

    const content = elicitContentOf(answer.content ?? {});
    if (content === undefined) {
      return this.cancel(`the answer for "${server}" holds a value that cannot go on the MCP wire`);
    }
    return { action: "accept", content };
  }

  private cancel(why: string): ElicitAnswer {
    this.app.log.warn(`[mcp] ${why}; the server is told "cancel"`);
    return { action: "cancel" };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * 服务器那份 `requestedSchema` → 宿主那一张表；画不成就交回 `undefined`。
 *
 * 画不成的三种情形各有一个后果，都不许拿「少画一格」顶：少画一格，用户交上来的那份 `accept` 就缺
 * 那一格，而服务器收到的是「用户同意了一份它没问过的表」；`required` 里点了一个它自己没声明的字段，
 * 那份表从此答不出任何一个能过校验的答案（`form/registry.ts` 的 `normalize` 会一直拒），那一条调用
 * 就挂死在这里。
 */
function formSchemaOf(requested: unknown): FormSchema | undefined {
  if (!isRecord(requested) || requested.type !== "object") return undefined;
  if (!isRecord(requested.properties)) return undefined;

  const properties: Record<string, FormField> = {};
  for (const [name, raw] of Object.entries(requested.properties)) {
    const field = fieldOf(raw);
    if (field === undefined) return undefined;
    properties[name] = field;
  }

  const required = requiredOf(requested.required);
  if (required === undefined) return undefined;
  if (required.some((name) => !(name in properties))) return undefined;

  return {
    type: "object",
    properties,
    ...(required.length === 0 ? {} : { required }),
  };
}

/** `required` 那一格：没写就是「没有必填」，写了但不是一串字段名就是这份 schema 读不懂 */
function requiredOf(raw: unknown): string[] | undefined {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return undefined;
  return raw.every((name) => typeof name === "string") ? (raw as string[]) : undefined;
}

/** 一格：七种类型照 `form/types.ts` 那张表摆，别的一律画不成 */
function fieldOf(raw: unknown): FormField | undefined {
  if (!isRecord(raw)) return undefined;

  const title = typeof raw.title === "string" ? { title: raw.title } : {};
  const description = typeof raw.description === "string" ? { description: raw.description } : {};

  if (raw.type === "string") {
    const choice = choiceOf(raw);
    const format = FORMATS.find((one) => one === raw.format);
    const minLength = numberOf(raw.minLength);
    const maxLength = numberOf(raw.maxLength);
    return {
      type: "string",
      ...title,
      ...description,
      ...(typeof raw.default === "string" ? { default: raw.default } : {}),
      // 认不出的 `format` 不画：那只是一个提示，值仍是一个字符串，面板拿它当普通文本收
      ...(format === undefined ? {} : { format }),
      ...(minLength === undefined ? {} : { minLength }),
      ...(maxLength === undefined ? {} : { maxLength }),
      ...(choice === undefined
        ? {}
        : {
            enum: choice.values,
            ...(choice.names === undefined ? {} : { enumNames: choice.names }),
          }),
    };
  }

  if (raw.type === "number" || raw.type === "integer") {
    const minimum = numberOf(raw.minimum);
    const maximum = numberOf(raw.maximum);
    return {
      type: raw.type,
      ...title,
      ...description,
      ...(typeof raw.default === "number" ? { default: raw.default } : {}),
      ...(minimum === undefined ? {} : { minimum }),
      ...(maximum === undefined ? {} : { maximum }),
    };
  }

  if (raw.type === "boolean") {
    return {
      type: "boolean",
      ...title,
      ...description,
      ...(typeof raw.default === "boolean" ? { default: raw.default } : {}),
    };
  }

  // 多选枚举：spec 里唯一允许的数组形状（普通数组没有候选，我们也没有画它的一格）
  if (raw.type === "array") {
    const items = choiceOf(raw.items);
    if (items === undefined) return undefined;
    const minItems = numberOf(raw.minItems);
    const maxItems = numberOf(raw.maxItems);
    return {
      type: "array",
      ...title,
      ...description,
      items: {
        type: "string",
        enum: items.values,
        ...(items.names === undefined ? {} : { enumNames: items.names }),
      },
      ...(Array.isArray(raw.default) && raw.default.every((one) => typeof one === "string")
        ? { default: raw.default as string[] }
        : {}),
      ...(minItems === undefined ? {} : { minItems }),
      ...(maxItems === undefined ? {} : { maxItems }),
    };
  }

  return undefined;
}

/** 面板认的那四个 `format`；第五个值在界面上什么校验都不做，而形参上看起来是有校验的 */
const FORMATS = ["email", "uri", "date", "date-time"] as const;

/**
 * 一格上的候选：`enum`（可选 `enumNames`），以及 spec 那两个带标题的写法（`oneOf` / `anyOf` 各一格
 * `{ const, title }`）。两种写法说的是同一件事，都收成 `enum` + `enumNames` —— 那一份才是宿主那张
 * 表有的形状（`form/types.ts` 的 `stringFieldSchema`）。
 */
function choiceOf(raw: unknown): { values: string[]; names?: string[] } | undefined {
  if (!isRecord(raw)) return undefined;

  if (Array.isArray(raw.enum) && raw.enum.every((one) => typeof one === "string")) {
    const values = raw.enum as string[];
    const names =
      Array.isArray(raw.enumNames) &&
      raw.enumNames.length === values.length &&
      raw.enumNames.every((one) => typeof one === "string")
        ? (raw.enumNames as string[])
        : undefined;
    return names === undefined ? { values } : { values, names };
  }

  const titled = Array.isArray(raw.oneOf) ? raw.oneOf : Array.isArray(raw.anyOf) ? raw.anyOf : undefined;
  if (titled === undefined || titled.length === 0) return undefined;
  if (!titled.every((one) => isRecord(one) && typeof one.const === "string")) return undefined;

  const values = titled.map((one) => (one as { const: string }).const);
  const names = titled.every((one) => isRecord(one) && typeof one.title === "string")
    ? titled.map((one) => (one as { title: string }).title)
    : undefined;
  return names === undefined ? { values } : { values, names };
}

/** 一格上的数值装饰：不是有限数就不带过去（带一个字符串进去，判据会变成 `NaN` 比较） */
function numberOf(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}

/**
 * 用户填的内容 → 线上那一份。
 *
 * 走到这里的内容已经过 `form/registry.ts` 的 `normalize`（按同一张表验过必填、候选、类型与范围），
 * 所以正常一路是原样过去；这一趟滤的是「表里声明过、但值不是那四种之一」那一格 —— 真有那么一格时
 * 整份交回 `undefined`（回 `cancel`），不发一份少了字段的 `accept`。
 */
function elicitContentOf(
  content: Record<string, unknown>,
): Record<string, ElicitContentValue> | undefined {
  const folded: Record<string, ElicitContentValue> = {};
  for (const [name, value] of Object.entries(content)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      folded[name] = value;
      continue;
    }
    if (Array.isArray(value) && value.every((one) => typeof one === "string")) {
      folded[name] = [...(value as string[])];
      continue;
    }
    return undefined;
  }
  return folded;
}
