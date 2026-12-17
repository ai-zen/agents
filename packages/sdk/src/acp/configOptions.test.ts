/**
 * `configOptions` 那两张下拉的折法（纯函数那一半：候选、当前值、`set_config_option` 的入参）。
 *
 * 判据钉在两条上：
 * - **`currentValue` 一定在 `options` 里**（协议硬要求：`MUST be one of the values in options`）——
 *   行上那一格不在候选里的三种情形各一条（模型被删了、档位不再由这台模型声明、跟随定义）；
 * - **换模型之后思考档的候选跟着变**：档位是那一台模型声明的，这张表每次都按行上那一台重算。
 */
import { describe, expect, it } from "vitest";

import {
  configChoiceOf,
  configFactsOf,
  configOptionsOf,
  ConfigOptionStates,
  DEFAULT_THINKING_VALUE,
  MODEL_CONFIG_ID,
  sessionConfigFactsOf,
  THINKING_CONFIG_ID,
  type ConfigModelRow,
  type SessionConfigFacts,
} from "./configOptions.js";

/** 两台模型：一台声明了 `low` / `high`，一台一档都没声明 */
const MODELS: readonly ConfigModelRow[] = [
  { id: "model-a", name: "Model A", reasoningLevels: ["low", "high"] },
  { id: "model-b", name: "Model B", reasoningLevels: [] },
];

/** 行上那两格的三种摆法 */
const FACTS_A: SessionConfigFacts = { modelId: "model-a", thinkingLevel: null };
const FACTS_B: SessionConfigFacts = { modelId: "model-b", thinkingLevel: null };

/** 一个下拉：`configId` → 那一格（`options` 摆平成一串 `value`，组那一支用不上） */
function optionOf(options: readonly unknown[], configId: string): Record<string, unknown> {
  const found = options.find((one) => (one as Record<string, unknown>)["configId"] === configId) as
    Record<string, unknown> | undefined;
  if (found === undefined) throw new Error(`这一张表里没有 "${configId}" 那一格`);
  return found;
}

/** 一格下拉的候选 value（`options` 可以是一串选项；这一层不摆组） */
function valuesOf(option: Record<string, unknown>): string[] {
  return (option["options"] as { value: string }[]).map((one) => one.value);
}

/** 一个本该抛的调用：交回它抛的那个失败，让用例自己看码 */
function thrown(work: () => unknown): unknown {
  try {
    work();
  } catch (cause) {
    return cause;
  }
  throw new Error("这一格本该抛，结果没有抛");
}

describe("configOptionsOf：两个下拉", () => {
  it("模型那一格：候选是清单那几台，当前值是行上点名的那一台", () => {
    const options = configOptionsOf(FACTS_A, MODELS);

    const model = optionOf(options, MODEL_CONFIG_ID);
    expect(model).toMatchObject({
      type: "select",
      name: "Model",
      category: "model",
      currentValue: "model-a",
    });
    expect(model["options"]).toEqual([
      { value: "model-a", name: "Model A" },
      { value: "model-b", name: "Model B" },
    ]);
  });

  it("思考那一格：候选是「跟随定义」加这台模型声明的那几档，当前值是「跟随定义」", () => {
    const options = configOptionsOf(FACTS_A, MODELS);

    const thinking = optionOf(options, THINKING_CONFIG_ID);
    expect(thinking).toMatchObject({
      type: "select",
      name: "Thinking",
      category: "thought_level",
      currentValue: DEFAULT_THINKING_VALUE,
    });
    expect(valuesOf(thinking)).toEqual([DEFAULT_THINKING_VALUE, "low", "high"]);
    // 「跟随定义」那一格有一个读得懂的标签（选项名不是 id 串出来的一句话）
    expect((thinking["options"] as { value: string; name: string }[])[0]).toMatchObject({
      value: DEFAULT_THINKING_VALUE,
      name: "Model default",
    });
  });

  it("思考档是行上点名的那一档：currentValue 是它", () => {
    const options = configOptionsOf({ modelId: "model-a", thinkingLevel: "high" }, MODELS);

    expect(optionOf(options, THINKING_CONFIG_ID)["currentValue"]).toBe("high");
  });

  it("换到一台一档都没声明的模型：思考那一格还在，只剩「跟随定义」", () => {
    const options = configOptionsOf(FACTS_B, MODELS);

    const thinking = optionOf(options, THINKING_CONFIG_ID);
    expect(valuesOf(thinking)).toEqual([DEFAULT_THINKING_VALUE]);
    expect(thinking["currentValue"]).toBe(DEFAULT_THINKING_VALUE);
  });

  it("换模型之后思考档的候选跟着变：同一份清单，两台模型的候选不一样", () => {
    const onA = valuesOf(optionOf(configOptionsOf(FACTS_A, MODELS), THINKING_CONFIG_ID));
    const onB = valuesOf(optionOf(configOptionsOf(FACTS_B, MODELS), THINKING_CONFIG_ID));

    expect(onA).toEqual([DEFAULT_THINKING_VALUE, "low", "high"]);
    expect(onB).toEqual([DEFAULT_THINKING_VALUE]);
  });

  it("模型那一格：行上那一台不在清单里时，它自己占一条候选（currentValue 才在候选里）", () => {
    const options = configOptionsOf({ modelId: "gone-model", thinkingLevel: null }, MODELS);

    const model = optionOf(options, MODEL_CONFIG_ID);
    expect(valuesOf(model)).toEqual(["gone-model", "model-a", "model-b"]);
    expect(model["currentValue"]).toBe("gone-model");
    // 那一台此刻没有档位可说（清单里查不到它）：思考那一格只剩「跟随定义」
    expect(valuesOf(optionOf(options, THINKING_CONFIG_ID))).toEqual([DEFAULT_THINKING_VALUE]);
  });

  it("思考那一格：行上那一档不在这台模型的候选里时，它自己占一条", () => {
    const options = configOptionsOf({ modelId: "model-a", thinkingLevel: "max" }, MODELS);

    const thinking = optionOf(options, THINKING_CONFIG_ID);
    expect(valuesOf(thinking)).toEqual([DEFAULT_THINKING_VALUE, "max", "low", "high"]);
    expect(thinking["currentValue"]).toBe("max");
  });

  it("配置里写着内核认不出的档位名：它不是候选（发不出去的档不摆出来）", () => {
    const options = configOptionsOf(FACTS_A, [
      { id: "model-a", name: "Model A", reasoningLevels: ["turbo", "low"] },
    ]);

    expect(valuesOf(optionOf(options, THINKING_CONFIG_ID))).toEqual([
      DEFAULT_THINKING_VALUE,
      "low",
    ]);
  });

  it("行上没有点名模型（null）：模型那一格整格不出现（说不出来是哪一台就不摆）", () => {
    const options = configOptionsOf({ modelId: null, thinkingLevel: null }, MODELS);

    expect(options.map((one) => (one as { configId: string }).configId)).toEqual([
      THINKING_CONFIG_ID,
    ]);
  });

  it("一台模型都没配：表里只剩思考那一格（模型那一格没有候选）", () => {
    const options = configOptionsOf(FACTS_A, []);

    const model = optionOf(options, MODEL_CONFIG_ID);
    expect(valuesOf(model)).toEqual(["model-a"]);
    expect(optionOf(options, THINKING_CONFIG_ID)["currentValue"]).toBe(DEFAULT_THINKING_VALUE);
  });
});

describe("configChoiceOf：set_config_option 折成 session.setModel 的那一格", () => {
  it("模型那一格：折成 modelId", () => {
    expect(configChoiceOf({ configId: MODEL_CONFIG_ID, type: "id", value: "model-b" })).toEqual({
      modelId: "model-b",
    });
  });

  it("思考那一格：折成 thinkingLevel", () => {
    expect(configChoiceOf({ configId: THINKING_CONFIG_ID, type: "id", value: "low" })).toEqual({
      thinkingLevel: "low",
    });
  });

  it("「跟随定义」那一格：折成 null（行上清掉档位）", () => {
    expect(
      configChoiceOf({
        configId: THINKING_CONFIG_ID,
        type: "id",
        value: DEFAULT_THINKING_VALUE,
      }),
    ).toEqual({ thinkingLevel: null });
  });

  it("不认得的 configId：-32602", () => {
    expect(
      thrown(() => configChoiceOf({ configId: "speed", type: "id", value: "fast" })),
    ).toMatchObject({ code: -32602 });
  });

  it("boolean 那一支（我们不摆开关）：-32602", () => {
    expect(
      thrown(() => configChoiceOf({ configId: THINKING_CONFIG_ID, type: "boolean", value: true })),
    ).toMatchObject({ code: -32602 });
  });

  it("值不是一个非空串：-32602", () => {
    expect(
      thrown(() => configChoiceOf({ configId: MODEL_CONFIG_ID, type: "id", value: "" })),
    ).toMatchObject({ code: -32602 });
  });
});

describe("configFactsOf 与 sessionConfigFactsOf：那两格从哪儿读", () => {
  it("一行上读那两格", () => {
    expect(configFactsOf({ modelId: "model-a", thinkingLevel: "low" })).toEqual({
      modelId: "model-a",
      thinkingLevel: "low",
    });
  });

  it("一格都不在（或者读不出来）就是 null", () => {
    expect(configFactsOf({})).toEqual({ modelId: null, thinkingLevel: null });
    expect(configFactsOf({ modelId: null, thinkingLevel: null })).toEqual({
      modelId: null,
      thinkingLevel: null,
    });
  });

  it("一片 `_session`：行上那两格读得出来", () => {
    expect(
      sessionConfigFactsOf({
        sessionUpdate: "_session",
        session: { modelId: "model-a", thinkingLevel: "high" },
      }),
    ).toEqual({ modelId: "model-a", thinkingLevel: "high" });
  });

  it("别的片、行已经没了（null）：都不是那张表的来源", () => {
    expect(
      sessionConfigFactsOf({ sessionUpdate: "agent_message_chunk", text: "x" }),
    ).toBeUndefined();
    expect(sessionConfigFactsOf({ sessionUpdate: "_session", session: null })).toBeUndefined();
    expect(sessionConfigFactsOf(undefined)).toBeUndefined();
  });
});

describe("ConfigOptionStates：一张表只在真的变了时发", () => {
  const TABLE_A = configOptionsOf(FACTS_A, MODELS);
  const TABLE_B = configOptionsOf(FACTS_B, MODELS);

  it("第一次要发；同一份再走一遍不发", () => {
    const states = new ConfigOptionStates();

    expect(states.advance("s1", FACTS_A, TABLE_A)).toBe(true);
    expect(states.advance("s1", FACTS_A, TABLE_A)).toBe(false);
  });

  it("换了一份就要发（换模型那张表里两格一起动）", () => {
    const states = new ConfigOptionStates();
    states.advance("s1", FACTS_A, TABLE_A);

    expect(states.advance("s1", FACTS_B, TABLE_B)).toBe(true);
    expect(states.advance("s1", FACTS_B, TABLE_B)).toBe(false);
  });

  it("行上那两格没动：不必重算那张表（`_session` 排队条数一动也一片）", () => {
    const states = new ConfigOptionStates();
    states.advance("s1", FACTS_A, TABLE_A);

    expect(states.unchanged("s1", FACTS_A)).toBe(true);
    expect(states.unchanged("s1", { modelId: "model-a", thinkingLevel: "low" })).toBe(false);
    // 没记过的会话：没有「没动」可言
    expect(states.unchanged("s9", FACTS_A)).toBe(false);
  });

  it("收场就忘：同一份再来时照发（这一段的账清掉了）", () => {
    const states = new ConfigOptionStates();
    states.advance("s1", FACTS_A, TABLE_A);

    states.forget("s1");

    expect(states.advance("s1", FACTS_A, TABLE_A)).toBe(true);
  });

  it("这一条连接关了：所有会话一起清", () => {
    const states = new ConfigOptionStates();
    states.advance("s1", FACTS_A, TABLE_A);

    states.clear();

    expect(states.advance("s1", FACTS_A, TABLE_A)).toBe(true);
  });
});
