import { describe, it, expect } from "vitest";
import type { AppConfig, ModelDefinition } from "../types/index.js";
import {
  DEFAULT_HANDOFF_THRESHOLD,
  normalizeConfig,
  normalizePrimaryModels,
  thresholdsFromModelRow,
} from "./normalize.js";
import { DEFAULT_APP_CONFIG } from "./constants.js";

/** 一个模型（只填用例关心的那几格，其余走 type assertion） */
function model(fields: Record<string, unknown> = {}): ModelDefinition {
  return { id: "m", name: "M", endpointId: "e", ...fields } as unknown as ModelDefinition;
}

function raw(value: ModelDefinition): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

const FACTORY_THRESHOLDS = {
  handoff: DEFAULT_HANDOFF_THRESHOLD,
  // 与出厂口径同一个比例：handoff 40% / guard 80% → 硬线是软线的 2 倍
  guard: DEFAULT_HANDOFF_THRESHOLD * 2,
};

describe("thresholdsFromModelRow：老配置里模型行上的两条线 → agent", () => {
  const models = [{ id: "m", tokenThresholds: { handoff: 400_000, guard: 800_000 } }];

  it("行上有就照抄（迁移是保行为，不是重新算）", () => {
    expect(thresholdsFromModelRow(models, "m")).toEqual({ handoff: 400_000, guard: 800_000 });
  });

  it("行上没有 / 模型不存在 → 出厂的两条线", () => {
    expect(thresholdsFromModelRow(models, undefined)).toEqual({
      handoff: DEFAULT_HANDOFF_THRESHOLD,
      guard: DEFAULT_HANDOFF_THRESHOLD * 2,
    });
    expect(thresholdsFromModelRow(models, "nope").guard).toBe(DEFAULT_HANDOFF_THRESHOLD * 2);
  });

  it("只有一条线时另一条按比例补；脏值当没填", () => {
    expect(thresholdsFromModelRow([{ id: "m", tokenThresholds: { handoff: 1000 } }], "m")).toEqual({
      handoff: 1000,
      guard: 2000,
    });
    expect(
      thresholdsFromModelRow([{ id: "m", tokenThresholds: { handoff: 0, guard: -1 } }], "m"),
    ).toEqual({
      handoff: DEFAULT_HANDOFF_THRESHOLD,
      guard: DEFAULT_HANDOFF_THRESHOLD * 2,
    });
  });
});
describe("normalizeConfig", () => {
  it("出厂模型补上出厂族名，imageModels 原样保留", () => {
    const factory = DEFAULT_APP_CONFIG.models[0]!;
    const config = {
      defaultModel: "m",
      endpoints: [],
      models: [{ ...factory, family: undefined as never }],
      imageModels: [{ id: "img", name: "IMG", endpointId: "e", modelName: "img" }],
    } as unknown as AppConfig;

    const result = normalizeConfig(config);
    expect(result.changed).toBe(true);
    expect(result.config.models[0]!.family).toBe(factory.family);
    expect(result.config.imageModels).toBe(config.imageModels);
  });

  it("无需改动时返回原对象（避免无谓写盘）", () => {
    const config = {
      endpoints: [],
      models: [{ ...DEFAULT_APP_CONFIG.models[0]! }],
      abortedMessageStrategy: "keep",
      abortedToolRoundStrategy: "fill",
    } as unknown as AppConfig;
    const result = normalizeConfig(config);
    expect(result.changed).toBe(false);
    expect(result.config).toBe(config);
  });

  it("保留 config.defaultModel（三级解析的全局兜底层，不补也不清）", () => {
    const config = {
      defaultModel: "m",
      endpoints: [],
      models: [{ ...DEFAULT_APP_CONFIG.models[0]! }],
      abortedMessageStrategy: "keep",
      abortedToolRoundStrategy: "fill",
    } as unknown as AppConfig;
    const result = normalizeConfig(config);
    expect(result.config.defaultModel).toBe("m");
    // 除此之外没什么可补的 → 不触发写盘（避免每次启动都重写 config.json）
    expect(result.changed).toBe(false);
  });

  it("同一份配置里既有缺阈值的模型、也有 defaultModel：补位只补它该补的", () => {
    const config = {
      defaultModel: "m",
      endpoints: [],
      models: [model()],
    } as unknown as AppConfig;
    const result = normalizeConfig(config);
    expect(result.changed).toBe(true);
    expect(result.config.defaultModel).toBe("m");
  });

  it("只补认得出出厂的那几条，其余保持同一引用", () => {
    const factory = DEFAULT_APP_CONFIG.models[0]!;
    const known = model({ id: factory.id });
    const unknown = model({ id: "用户自建" });
    const config = { endpoints: [], models: [known, unknown] } as unknown as AppConfig;

    const result = normalizeConfig(config);
    expect(result.changed).toBe(true);
    expect(result.config.models![0]!.family).toBe(factory.family);
    // 用户自建的那条一个字都不动，连引用都不换
    expect(result.config.models![1]).toBe(unknown);
  });

  it("补齐缺失的中断策略，原对象不被就地改", () => {
    const config = { endpoints: [], models: [] } as unknown as AppConfig;
    const result = normalizeConfig(config);
    expect(result.changed).toBe(true);
    expect(result.config.abortedMessageStrategy).toBe("keep");
    expect(result.config.abortedToolRoundStrategy).toBe("fill");
    expect(config.abortedMessageStrategy).toBeUndefined();
  });

  it("中断策略非法 → 改写成出厂默认；合法值原样保留", () => {
    const bad = normalizeConfig({
      endpoints: [],
      models: [],
      abortedMessageStrategy: "nope",
      abortedToolRoundStrategy: "fill",
    } as unknown as AppConfig);
    expect(bad.changed).toBe(true);
    expect(bad.config.abortedMessageStrategy).toBe("keep");
    expect(bad.config.abortedToolRoundStrategy).toBe("fill");

    const kept = normalizeConfig({
      endpoints: [],
      models: [],
      abortedMessageStrategy: "drop",
      abortedToolRoundStrategy: "drop",
    } as unknown as AppConfig);
    expect(kept.changed).toBe(false);
    expect(kept.config.abortedMessageStrategy).toBe("drop");
    expect(kept.config.abortedToolRoundStrategy).toBe("drop");
  });
});

describe("normalizeEndpointCapabilities：补齐端点缺失的能力位", () => {
  const endpoint = (fields: Record<string, unknown>) =>
    ({
      id: "deepseek",
      name: "DeepSeek",
      apiKey: "sk-x",
      baseUrl: "https://api.deepseek.com/v1",
      ...fields,
    }) as any;

  /** 中断策略显式给足：否则 normalizeAbortStrategies 自己就会把 changed 置 true，干扰断言 */
  const configOf = (endpoints: any[]) =>
    ({
      endpoints,
      models: [],
      imageModels: [],
      abortedMessageStrategy: "keep",
      abortedToolRoundStrategy: "fill",
    }) as unknown as AppConfig;

  it("deepseek 缺 capabilities → 按出厂补上 filesApi", () => {
    const { config, changed } = normalizeConfig(configOf([endpoint({})]));
    expect(changed).toBe(true);
    expect(config.endpoints[0]!.capabilities).toEqual({ filesApi: true });
  });

  it("用户显式写了 filesApi: false → 绝不覆盖（那是明确表态）", () => {
    const { config, changed } = normalizeConfig(
      configOf([endpoint({ capabilities: { filesApi: false } })]),
    );
    expect(config.endpoints[0]!.capabilities).toEqual({ filesApi: false });
    expect(changed).toBe(false);
  });

  it("capabilities 已存在（哪怕空对象）→ 一个字段都不动", () => {
    const { config, changed } = normalizeConfig(configOf([endpoint({ capabilities: {} })]));
    expect(config.endpoints[0]!.capabilities).toEqual({});
    expect(changed).toBe(false);
  });

  it("用户自建端点（id 不在出厂清单）→ 不动（猜错会把上传打到不存在的 /files）", () => {
    const { config, changed } = normalizeConfig(
      configOf([endpoint({ id: "my-own", name: "Mine", baseUrl: "https://example.test/v1" })]),
    );
    expect(config.endpoints[0]!.capabilities).toBeUndefined();
    expect(changed).toBe(false);
  });

  it("出厂也没有能力的端点（如 openai）→ 不凭空造能力位", () => {
    const { config, changed } = normalizeConfig(
      configOf([endpoint({ id: "openai", name: "OpenAI" })]),
    );
    expect(config.endpoints[0]!.capabilities).toBeUndefined();
    expect(changed).toBe(false);
  });

  it("幂等：补过一次之后再跑就不再有改动（补位只发生一次）", () => {
    const first = normalizeConfig(configOf([endpoint({})]));
    expect(first.changed).toBe(true);
    const second = normalizeConfig(first.config);
    expect(second.changed).toBe(false);
    expect(second.config.endpoints[0]!.capabilities).toEqual({ filesApi: true });
  });

  it("不把副作用浇到调用方手里的旧对象上", () => {
    const original = endpoint({});
    normalizeConfig(configOf([original]));
    expect(original.capabilities).toBeUndefined();
  });
});

describe("normalizePrimaryModels：一个端点最多一条首要模型", () => {
  const at = (id: string, endpointId: string, primary?: boolean): ModelDefinition =>
    model({ id, endpointId, ...(primary === undefined ? {} : { primary }) });

  it("同端点两条 primary → 只留清单里靠前的那条", () => {
    const { models, changed } = normalizePrimaryModels([
      at("a", "e1", true),
      at("b", "e1", true),
      at("c", "e2", true),
    ]);
    expect(changed).toBe(true);
    expect(models[0]!.primary).toBe(true);
    expect(models[1]!.primary).toBeUndefined();
    // 另一个端点的那条不受影响
    expect(models[2]!.primary).toBe(true);
  });

  it("一条 primary 都没有 → 不补（那是合法状态，客户端退化为让用户选）", () => {
    const { models, changed } = normalizePrimaryModels([at("a", "e1"), at("b", "e1")]);
    expect(changed).toBe(false);
    expect(models.every((item) => item.primary === undefined)).toBe(true);
  });

  it("不把副作用浇到调用方手里的旧对象上", () => {
    const first = at("a", "e1", true);
    const second = at("b", "e1", true);
    normalizePrimaryModels([first, second]);
    expect(second.primary).toBe(true);
  });

  it("出厂清单每个端点最多一条首要模型", () => {
    const primaries = (DEFAULT_APP_CONFIG.models ?? []).filter((item) => item.primary === true);
    // 每个出厂端点都该有一条首要模型（首启只选服务商时就靠它落模型）
    for (const endpoint of DEFAULT_APP_CONFIG.endpoints ?? []) {
      const count = primaries.filter((item) => item.endpointId === endpoint.id).length;
      expect(count, `${endpoint.id} 的首要模型条数`).toBe(1);
    }
  });

  it("normalizeConfig 会带上这条收敛（幂等）", () => {
    const config = {
      endpoints: [],
      models: [
        model({
          id: "a",
          endpointId: "e",
          family: "deepseek-chat",
          primary: true,
          tokenThresholds: { handoff: 1, guard: 2 },
        }),
        model({
          id: "b",
          endpointId: "e",
          family: "deepseek-chat",
          primary: true,
          tokenThresholds: { handoff: 1, guard: 2 },
        }),
      ],
      abortedMessageStrategy: "keep",
      abortedToolRoundStrategy: "fill",
    } as unknown as AppConfig;
    const first = normalizeConfig(config);
    expect(first.changed).toBe(true);
    expect(first.config.models[1]!.primary).toBeUndefined();
    expect(normalizeConfig(first.config).changed).toBe(false);
  });
});

describe("旧配置的参数补丁 → ChatParams", () => {
  const factory = DEFAULT_APP_CONFIG.models[0]!;

  const configWith = (defaultParams: Record<string, unknown>): AppConfig =>
    ({
      endpoints: DEFAULT_APP_CONFIG.endpoints,
      models: [{ ...factory, family: undefined as never, defaultParams: defaultParams as never }],
      agents: [],
    }) as unknown as AppConfig;

  it("reasoning_effort 搬成档位，none 变 off", () => {
    expect(
      normalizeConfig(configWith({ reasoning_effort: "max" })).config.models[0]!.defaultParams,
    ).toEqual({
      reasoningLevel: "max",
    });
    expect(
      normalizeConfig(configWith({ reasoning_effort: "none" })).config.models[0]!.defaultParams,
    ).toEqual({
      reasoningLevel: "off",
    });
  });

  it("只有 thinking 开关时按那家的默认档补：enabled → high，disabled → off", () => {
    expect(
      normalizeConfig(configWith({ thinking: { type: "enabled" } })).config.models[0]!
        .defaultParams,
    ).toEqual({
      reasoningLevel: "high",
    });
    expect(
      normalizeConfig(configWith({ thinking: { type: "disabled" } })).config.models[0]!
        .defaultParams,
    ).toEqual({
      reasoningLevel: "off",
    });
  });

  it("其余键按新名字搬：max_tokens → maxOutputTokens", () => {
    expect(
      normalizeConfig(configWith({ max_tokens: 4096, temperature: 0.2 })).config.models[0]!
        .defaultParams,
    ).toEqual({ maxOutputTokens: 4096, temperature: 0.2 });
  });

  it("厂商键迁移之后不保留（被档位与方言取代）", () => {
    const migrated = normalizeConfig(configWith({ provider_options: { x: 1 } })).config.models[0]!
      .defaultParams as Record<string, unknown>;
    expect(migrated.reasoningLevel).toBeUndefined();
    expect("provider_options" in migrated).toBe(false);
  });
});
