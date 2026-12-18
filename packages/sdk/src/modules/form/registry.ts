/**
 * 表单登记表：出表、答表、这一段没了跟着收。**这一域只交 awaitable 那一口**（{@link Forms.askAwaitable}）。
 *
 * 语义照旧版（`reference/agents/packages/host/src/modules/form/registry.ts:1-246`），四处与那一份相同：
 *
 * 1. **只活在内存里**：没有库表，也没有状态格。一张表的去处只有两条 —— 被答了、它那一段没了 ——
 *    两条都在这张表上收场：答过的那一条当场摘掉，所以「还挂着」与「在表里」是同一个事实。多留一格
 *    `state` 会让两处各说一半（表里有它、状态说已答），读到这种中间态的调用方得自己判断信哪一个。
 * 2. **一段会话同时只挂一张**：撞软线是可能连着来的，用户没答时后来的人等的是同一张，不再新问一张
 *    （`ACCEPTANCE.md` 4.4）。「一段一张」是关于表的规则，所以它挂在表这一处、与谁来问无关：交接那一侧
 *    （`plugins/handoff/Ask.ts` 的三选一）与 MCP elicitation（`plugins/mcp/McpElicitation.ts`）问进来的
 *    都是同一张。一张表也只有一个等待者 —— 答复属于出那一次问的人，不属于后来问同一段会话的人。
 * 3. **表单只有一次生命**：答过的再答一次落到 `not-found` 上。不留「上次答的是什么」那一格：
 *    留着它就得回答「答过之后还能不能改」，而这个项目里没有改答案这回事。
 * 4. **答了、或者那一段没了，两个去处都不拿「编一个答案」顶**：`forget` 不发事件（见 {@link forget}）。
 *
 * 只留 `askAwaitable` 那一口：旧版另有一个「出一张表、谁都不等」的 `ask`，本仓没有这一条路。出表
 * 的就是交接那张三选一与 MCP elicitation 两处，两处都要等一个答复；而「题只能被答、答完由宿主办掉」
 * 这两句之下没有「出了不管」的用法（`TRD.md` §1.2）。
 *
 * 出表怎么上线（旧版是全局事件总线，本仓没有那条流）：两件事都发，
 * - 根上那两条事件（`form.requested` / `form.answered`，名字在 `events.ts`）—— 进程内的事实，
 *   与 `definition.changed` 那几条同一档，观察者不必连着某一段会话；
 * - 这一段自己的 `session.update` 流上的一片 `_form`（整份挂着的那几张，形状见 `session/updates.ts`）
 *   —— 客户端拿它画表、答完之后拿它把表收掉。旧版那两条事件经由全局总线到客户端，本仓全局的那一条流
 *   （`session.watch`）只说行（新来 / 变了 / 没了），表不跟它走；而真正到得了屏幕的是这一片，根上那两条
 *   只是进程内的事实，今天没有线上消费者。
 *
 * 这里会出什么错：只发根上那两条事件而不推 `_form` —— 客户端要等到下一次 `form.list` 才知道有人要
 * 它填表，而这张表在这一段时间里一直挂着等答复；或者反过来只推流不发事件 —— 进程内想看「这台宿主
 * 什么时候问过人」的地方（将来的审计、测试）一处也看不到。
 */

import type { App } from "../../app/App.js";
import type { Translator } from "../translator/index.js";
import { HostError } from "../../link/hostError.js";
import type { AskInput, FormAnswer, FormField, FormRequest } from "./types.js";

export type FormDeps = Pick<App, "events" | "sessions" | "translator" | "clock" | "ids">;

/** 一份表出得成不成：`created` 是这一次新出的，`false` 是这一段已经挂着一张（交回那一张） */
export interface AskedForm {
  readonly request: FormRequest;
  readonly created: boolean;
  /**
   * 答复到手时兑现；`undefined` 是「没人答它了」（那一段没了），不是「用户说了不」。
   *
   * `created: false` 那一趟也是 `undefined`：这一段上挂着的那一张是别人问的，那一份答复不是这一趟的
   * 答案（见 `Forms.askAwaitable`）。
   */
  readonly answer: Promise<FormAnswer | undefined>;
}

export class Forms {
  /** 此刻挂着的表，按表单 id。答过 / 那一段没了之后这一条就不在了 */
  private readonly requests = new Map<string, FormRequest>();
  /**
   * 会话 id → 表单 id：「一段会话同时只挂一张」（见文件头第 2 条）。
   *
   * 它是 `requests` 的索引而不是第二份真话：写入口只有 {@link publish} 与 {@link take}，两处同时写
   * 这两个表。留着它是因为「这一段有没有表」每一次出表都要问，而扫一遍整张表在多段会话同时撞线时
   * 是平方级的读。
   */
  private readonly hanging = new Map<string, string>();
  /**
   * 等答复的那一个人，按表单 id。与 `requests` 同生同死：表里没了的那一条，这里也不能留着。
   *
   * 一张表只有一个等待者：答复是**出那一次问的**那一个人的。后来才来问同一段会话的那一趟不再登记
   * 第二个（它问的那张表没出，`created: false`），也不拿别人那一份答复当自己的答案 ——
   * 两个出表人里，交接那一侧自己挡住第二次（`plugins/handoff/Ask.ts` 的 `asking`），MCP elicitation
   * 拿到 `created: false` 就回 `cancel`（`ACCEPTANCE.md` 5.9「回 `cancel`，不排队」）。
   *
   * 不进 `FormRequest` 本体：那一份是要发到客户端去的（`form.requested` 的载荷与 `_form` 那一片），
   * 一个函数放进去既过不了 wire，也不是表单的一部分。
   */
  private readonly waiting = new Map<string, (answer: FormAnswer | undefined) => void>();

  constructor(private readonly deps: FormDeps) {}

  /**
   * 出一份表单并等一个答复。语义与旧版同名方法一致（`registry.ts:170-186`）：
   * `undefined` 是「没人答它了」（那一段没了），调用方据此按「没人做决定」处置，不能当成否定答复。
   *
   * **先登记再发事件**：`form.requested` 一出去（`_form` 那一片同理），答的人就可能在同一拍把答案
   * 递回来（同步的订阅者就是那样），而那一刻如果没人在等，这个 Promise 就永远不会兑现。
   *
   * 登记的只有**新出**那一张（`created: true`）。这一段上已经挂着别人那一张时（`created: false`），
   * 交回来的 `request` 是那一张、答复也是那一次问的 —— 这一趟拿到 `undefined`（与「没人答它了」同一个
   * 去处），不拿别人的答复当自己的答案。
   */
  askAwaitable(input: AskInput): AskedForm {
    const { request, created } = this.create(input);
    const answer = created
      ? new Promise<FormAnswer | undefined>((resolve) => {
          this.waiting.set(request.id, resolve);
        })
      : Promise.resolve(undefined);
    this.publish(request);
    return { request, created, answer };
  }

  get(id: string): FormRequest | undefined {
    return this.requests.get(id);
  }

  /** 这一段上还挂着的表（今天最多一张，见文件头第 2 条）；没有就是空数组 */
  list(sessionId: string): FormRequest[] {
    const id = this.hanging.get(sessionId);
    if (id === undefined) return [];
    const request = this.requests.get(id);
    return request === undefined ? [] : [request];
  }

  /**
   * 答一份表单：它离开登记表，两条事实（事件与流上那一片）在这一拍发出去，等答复的那一个人拿到答复。
   *
   * 已经答过的那一份到此为止 —— 它不在表里了，再答一次落到 `form-missing` 上。那一句说的是
   * 「没有一张 id 为它的表在等答复」，把人要做的动作说清楚（可能是已经答过了，也可能是 id 抄错了），
   * 不抛一个没有主语的错。
   *
   * `accept` 的 `content` 按它自己那张表校验一遍：面板由客户端渲染，但填进来的是用户，而接上外部
   * 服务器之后这一格还会来自更远的地方 —— 形状不对就在这里拒，别让一个类型错的值穿到下游去。
   */
  answer(id: string, answer: FormAnswer): FormRequest {
    const request = this.get(id);
    if (request === undefined) {
      throw this.missing(id);
    }

    // 那一句「答案不合这张表」按**这张表挂在的那一段会话**所属那个项目的语言说（`TRD.md` §18.3）；
    // 下一条 `missing` 那两句手上没有会话（那一张表已经不在了），它读的是数据根那一份
    const normalized = normalize(
      request,
      answer,
      this.deps.translator.at({
        workspaceId: this.deps.sessions.row(request.sessionId)?.workspaceId,
      }),
    );

    this.take(request);
    this.deps.events.emit({
      name: "form.answered",
      sessionId: request.sessionId,
      formId: id,
      answer: normalized,
    });
    this.publishStream(request.sessionId);
    const settle = this.waiting.get(id);
    this.waiting.delete(id);
    // 兑现排在事件与那一片之后：等答复的那一方拿到答案就会起一趟活（交接），而「这一张表被答了」
    // 这一条事实应当先于那趟活到观察者手上
    settle?.(normalized);
    return request;
  }

  /**
   * 这一段没了：挂在它上面的表跟着没，等答复的那一个人解出 `undefined`。
   *
   * 不在这里发事件、也不推 `_form`：表单的去处只有两条事实，一条是「出了」、一条是「答了」，而没有
   * 哪一种能说「表单没被答就没了」。硬拿 `form.answered` 顶替是编一个没发生过的答案 —— 客户端会照着
   * 那个值去走一遍「答完之后该发生什么」（旧版 `registry.ts:188-206` 同一句）。
   *
   * 流上那一片也不必推：调用它的是删会话那一处，那一段的流在同一个同步块里收尾。
   */
  forget(sessionId: string): void {
    const request = this.list(sessionId)[0];
    if (request === undefined) return;
    this.take(request);
    const settle = this.waiting.get(request.id);
    this.waiting.delete(request.id);
    settle?.(undefined);
  }

  /**
   * 造一份表：id 与时间在这里给，内容由调用方给。这一段已经挂着一张就把那一张交回去（`created: false`）
   * —— 调用方据此能分清「这次新出了一张」与「等的是原来那一张」。
   */
  private create(input: AskInput): { request: FormRequest; created: boolean } {
    const existing = this.list(input.sessionId)[0];
    if (existing !== undefined) return { request: existing, created: false };

    return {
      created: true,
      request: {
        id: this.deps.ids.next(),
        sessionId: input.sessionId,
        message: input.message,
        requestedSchema: input.requestedSchema,
        ...(input.buttons === undefined ? {} : { buttons: [...new Set(input.buttons)] }),
        // 缺省挡着：表单就是为「停下来问」而造的，不挡的那一种是调用方显式说出来的
        blocking: input.blocking ?? true,
        createdAt: this.deps.clock.now(),
      },
    };
  }

  /** 表单进表、两条事实出去（只有 `askAwaitable` 这一条路，所以它只有这一个调用点） */
  private publish(request: FormRequest): void {
    // 已经挂着的那一张（`create` 交回的就是表里那一份）：不重发事件，也不再进一次表
    if (this.requests.get(request.id) === request) return;

    this.requests.set(request.id, request);
    this.hanging.set(request.sessionId, request.id);
    this.deps.events.emit({
      name: "form.requested",
      sessionId: request.sessionId,
      request,
    });
    this.publishStream(request.sessionId);
  }

  /** 一条表离开登记表：两张表一起摘（见 `hanging` 那一段话） */
  private take(request: FormRequest): void {
    this.requests.delete(request.id);
    if (this.hanging.get(request.sessionId) === request.id) {
      this.hanging.delete(request.sessionId);
    }
  }

  /**
   * 这一段此刻挂着哪几张：整份推一片 `_form`。
   *
   * 整份而不是「多了哪一张、少了哪一张」：与 `_inbox` 同一个理由（`session/updates.ts` 那一段），
   * 而且答完那一片与出表那一片在这里是同一个形状 —— 空数组就是「没有表在等答复」，客户端不必为
   * 「表没了」再写一种帧。
   *
   * 那一段没有活物就不推：它没有流，推到哪一条上都是错的（`Notices.emit` 同一个做法）。
   */
  private publishStream(sessionId: string): void {
    const live = this.deps.sessions.get(sessionId);
    if (live === undefined) return;
    void live.then(
      (session) => session.emitUpdate({ sessionUpdate: "_form", forms: this.list(sessionId) }),
      () => undefined,
    );
  }

  /** 「没有这张表在等答复」那一句：不存在与已经答过是同一句话，两者在表这一侧没有区别 */
  private missing(id: string): HostError {
    return new HostError(
      "not-found",
      "form-missing",
      this.deps.translator.t("没有一张 id 为 {formId} 的表在等答复（可能已经答过了）", {
        formId: id,
      }),
      { entity: "form", formId: id },
    );
  }
}

/**
 * 把一次作答收成能落地的那一份：`accept` 校验内容，另两种把内容丢掉。
 *
 * 校验只做这张表声明过的事（必填、枚举、类型与范围），不引入 JSON Schema 引擎：表由宿主或者 MCP
 * 服务器按同一个子集给出，子集之外的东西本来就该在产生它的那一侧被挡掉（旧版
 * `registry.ts:212-247` 的 `normalize` / `checkField` / `rangeProblem` 三份，合为一处）。
 */
function normalize(request: FormRequest, answer: FormAnswer, t: Translator): FormAnswer {
  if (answer.action !== "accept") {
    // 拒了、关掉了：内容没有意义，留着它就是一份没人认领的输入
    return { action: answer.action };
  }

  const content = answer.content ?? {};
  const { properties, required } = request.requestedSchema;

  for (const name of required ?? []) {
    if (!(name in content)) throw invalid(t, request.id, `缺字段 ${name}`);
  }

  for (const [name, value] of Object.entries(content)) {
    const field = properties[name];
    if (field === undefined) throw invalid(t, request.id, `表里没有字段 ${name}`);
    const problem = checkField(field, value);
    if (problem !== undefined) throw invalid(t, request.id, `${name}：${problem}`);
  }

  return { action: "accept", content };
}

/** 一格的值对不对；对就交回 `undefined`。判据全部来自这一格自己声明过的装饰 */
function checkField(field: FormField, value: unknown): string | undefined {
  switch (field.type) {
    case "string":
      if (typeof value !== "string") return "不是字符串";
      if (field.enum !== undefined && !field.enum.includes(value)) return "不在候选里";
      if (field.minLength !== undefined && value.length < field.minLength) return "太短";
      if (field.maxLength !== undefined && value.length > field.maxLength) return "太长";
      return undefined;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) return "不是数字";
      return rangeProblem(field, value);
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value)) return "不是整数";
      return rangeProblem(field, value);
    case "boolean":
      return typeof value === "boolean" ? undefined : "不是布尔值";
    case "array": {
      if (!Array.isArray(value)) return "不是数组";
      if (!value.every((item) => typeof item === "string" && field.items.enum.includes(item))) {
        return "有不在候选里的项";
      }
      if (field.minItems !== undefined && value.length < field.minItems) return "项数太少";
      if (field.maxItems !== undefined && value.length > field.maxItems) return "项数太多";
      return undefined;
    }
  }
}

function rangeProblem(
  field: { minimum?: number; maximum?: number },
  value: number,
): string | undefined {
  if (field.minimum !== undefined && value < field.minimum) return "小于下限";
  if (field.maximum !== undefined && value > field.maximum) return "大于上限";
  return undefined;
}

/**
 * 「答案不合这张表」那一句。分类是 `invalid-params`：客户端拿的是自己画的那张表，填错了就该在
 * 同一个对话框里重填，而不是像「表单不存在」那样把这一个面板收掉。
 */
function invalid(t: Translator, formId: string, reason: string): HostError {
  return new HostError(
    "invalid-params",
    "form-answer-invalid",
    t("表单 {formId} 的答案不合这张表：{reason}", { formId, reason }),
    { entity: "form", formId, reason },
  );
}
