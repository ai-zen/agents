import { promises as fs } from "node:fs";
import { dirname, join } from "node:path";
import type { AppConfig, AgentDefinition, EndpointDefinition } from "../types/index.js";
import { SILENT_LOG, type LogSink } from "../shared/logger.js";
import {
  DEFAULT_AGENT_ID,
  DEFAULT_AGENT_DEFINITION,
  DEFAULT_SUBAGENT_ID,
  DEFAULT_SUBAGENT_DEFINITION,
  DEFAULT_APP_CONFIG,
  DEFAULT_MCP_CONFIG,
  CONFIG_SUB_DIRS,
} from "./constants.js";
import { FACTORY_SKILLS, isCustomSkill } from "./factory-skills.js";
import { normalizeConfig, thresholdsFromModelRow } from "./normalize.js";

/**
 * 配置坏了、已经按出厂恢复之后的回调（参数是坏掉的那个文件路径）。
 *
 * 恢复本身在读的那一刻就做完了（写回出厂配置 + 返回出厂配置）；这个回调只负责让上层
 * 能告诉用户「你的配置被重置过一次」。
 */
export type ConfigRecoveredHandler = (path: string) => void | Promise<void>;

export class ConfigManager {
  readonly configPath: string;
  readonly basePath: string;

  /** 当前配置里的模型 id 集合（bootstrap 时填充，供默认 Agent 校验 modelId） */
  private knownModelIds: Set<string> = new Set();

  /** 配置坏了被恢复出厂之后要通知的那一下（不注入就只是恢复，不告诉任何人） */
  private readonly onRecovered?: ConfigRecoveredHandler;

  /** 日志口（不注入就不记）：策略表 / 出厂 Skill 读不出来时的那几句话走它 */
  private readonly logger: LogSink;

  /**
   * `configPath` 是 `config.json` 的路径，`basePath` 取它的同级目录。
   */
  constructor(
    configPath: string,
    onRecovered?: ConfigRecoveredHandler,
    logger: LogSink = SILENT_LOG,
  ) {
    this.configPath = configPath;
    this.basePath = dirname(configPath);
    this.onRecovered = onRecovered;
    this.logger = logger;
  }

  /**
   * 读取配置。文件不存在时返回出厂默认配置；文件坏了（解析不了 / 不是对象）时
   * 恢复出厂并写回磁盘，也返回出厂默认配置（见 `readRaw`）。
   *
   * 读到即补位（`config/normalize.ts`）：缺字段或非法值补成出厂值，上层拿到的永远是
   * 合法形状（阈值两条齐、中断策略合法、端点能力位不缺）。
   * 补位结果不在这里落盘——落盘只在 `ensureDefaultConfig()` 做一次。
   */
  async read(): Promise<AppConfig> {
    const raw = await this.readRaw();
    return raw ? normalizeConfig(raw).config : { ...DEFAULT_APP_CONFIG };
  }

  /**
   * 读磁盘原文（不做任何补位/同步），供 `ensureDefaultConfig()` 对比写盘用。
   *
   * 文件在但读不成配置（JSON 解析不了、或者解析出来不是对象）就是一档「坏」：先把坏文件
   * 改名留档，再用出厂配置写回磁盘，再回调一次，返回出厂配置。写回是为了让下次启动不再
   * 遇到同一个坏文件 —— 只返回默认值不落盘，用户每次开客户端都会再撞一次。
   *
   * 留档不是为了兜底，是为了数据：`config.json` 一恢复，用户的端点与密钥就全没了，
   * 残骸是唯一能查回「我原来配了什么」的地方。
   */
  private async readRaw(): Promise<AppConfig | null> {
    try {
      await fs.access(this.configPath);
    } catch {
      return null;
    }
    const raw = await fs.readFile(this.configPath, "utf-8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // 解析不了与「解析出来不是对象」是同一档坏
      parsed = null;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      await this.archiveBroken(this.configPath);
      await this.write(DEFAULT_APP_CONFIG);
      await this.onRecovered?.(this.configPath);
      return { ...DEFAULT_APP_CONFIG };
    }
    return parsed as AppConfig;
  }

  async write(config: AppConfig): Promise<void> {
    // `mkdir(recursive)` 幂等：目录已在时直接返回，不必先用 `access` 探一遍
    await fs.mkdir(dirname(this.configPath), { recursive: true });

    const tmpPath = this.configPath + ".tmp";
    await fs.writeFile(tmpPath, JSON.stringify(config, null, 2), "utf-8");
    await fs.rename(tmpPath, this.configPath);
  }

  async ensureDirs(): Promise<void> {
    await fs.mkdir(this.basePath, { recursive: true });
    for (const dir of CONFIG_SUB_DIRS) {
      await fs.mkdir(join(this.basePath, dir), { recursive: true });
    }
  }

  /**
   * 确保 config.json 存在。不存在时写入出厂默认配置 DSL。
   *
   * 已存在时执行「出厂清单同步」（见 syncManagedConfig）：
   * models / imageModels 中凡是没有 `custom: true` 的 InboxEntry 一律视为出厂托管，
   * 会被移除并替换为 DEFAULT_APP_CONFIG 中的最新定义；标了 `custom: true` 的
   * InboxEntry 视为用户自有，原样保留。同步结果与磁盘内容一致时不写盘。
   */
  async ensureDefaultConfig(): Promise<AppConfig> {
    const onDisk = await this.readRaw();
    if (!onDisk) {
      await this.ensureDirs();
      await this.write(DEFAULT_APP_CONFIG);
      return { ...DEFAULT_APP_CONFIG };
    }

    // 先把缺的字段补成出厂值，再同步出厂模型清单；两者结果与磁盘原文不同才写盘
    const normalized = normalizeConfig(onDisk).config;
    const synced = syncManagedConfig(normalized);
    if (JSON.stringify(synced) !== JSON.stringify(onDisk)) {
      await this.write(synced);
    }
    return synced;
  }

  /**
   * 把老配置里模型行上的两条阈值线搬到 agent 定义上（一次性）。
   *
   * 为什么在这一层做：阈值现在归 agent，而「这个 agent 当初用的模型」只有它能算出来
   *（定义上的 `modelId` → `config.defaultModel`）。读的值是**未归一**的那份配置 —— 归一之后模型
   * 行上就没有 `tokenThresholds` 了，所以这一步必须排在 `ensureDefaultConfig()` 之前。
   *
   * 只补缺的：已经有 `tokenThresholds` 的 agent 一个字都不动（用户可能已经改过），也不做
   * 「从模型再算一遍」那种会悄悄覆盖用户选择的动作。
   *
   * @returns 实际写入的 agent id 列表
   */
  async ensureAgentThresholds(raw: AppConfig): Promise<string[]> {
    const written: string[] = [];

    for (const dir of [join(this.basePath, "agents"), join(this.basePath, "sub-agents")]) {
      let files: string[];
      try {
        files = (await fs.readdir(dir)).filter((file) => file.endsWith(".json"));
      } catch (error) {
        // 目录还没建是首次启动的正常路径
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }

      for (const file of files) {
        const path = join(dir, file);
        const definition = JSON.parse(await fs.readFile(path, "utf-8")) as AgentDefinition;
        if (definition.tokenThresholds !== undefined) continue;

        const modelId = definition.modelId ?? raw.defaultModel;
        const migrated: AgentDefinition = {
          ...definition,
          tokenThresholds: thresholdsFromModelRow(raw.models ?? [], modelId),
          updatedAt: new Date().toISOString(),
        };

        await fs.writeFile(path, JSON.stringify(migrated, null, 2), "utf-8");
        written.push(definition.id);
        this.logger.info?.(
          `[ConfigManager] 阈值搬到 agent：${definition.id}（按模型 ${modelId ?? "未知"} 的两条线）`,
        );
      }
    }

    return written;
  }

  /**
   * 确保 basePath/agents/default.json 存在。
   *
   * - default.json 已存在且 custom === true → 用户声明为自定义，不替换提示词（缺 modelId 仍补）
   * - default.json 已存在且 custom !== true → 同步出厂提示词（messages），
   *   其余字段（name/permissions 等）保留；提示词与 modelId 都一致时不写盘
   * - agents/ 为空 → 写入默认 Agent（含 modelId）
   * - 已有其他 Agent → 返回 null
   *
   * 模型按三级解析（` 会话级覆盖 > AgentDefinition.modelId > AppConfig.defaultModel`）。
   * 这里只负责把默认 Agent 的 `modelId` 补齐 —— 老配置里的 Agent 定义可能根本没写
   * `modelId`（用户的兜底是 `config.defaultModel`），补齐时优先用它，升级才不会改变用户
   * 实际在用的模型。
   *
   * @param defaultModel 配置里的 `defaultModel`（三级解析的兜底那一级）。仅在默认 Agent
   *   既无 modelId 且该模型仍在模型清单里时用它补齐，让升级不改变用户实际在用的模型。
   *   注意它不是「永远生效的兜底」：Agent 自己绑了模型就轮不到它（见 `resolveModel`）。
   */
  async ensureDefaultAgent(defaultModel?: string): Promise<AgentDefinition | null> {
    const agentsDir = join(this.basePath, "agents");
    const defaultPath = join(agentsDir, `${DEFAULT_AGENT_ID}.json`);
    const fallbackModelId =
      defaultModel && this.knownModelIds.has(defaultModel)
        ? defaultModel
        : DEFAULT_AGENT_DEFINITION.modelId;

    try {
      const existing = JSON.parse(await fs.readFile(defaultPath, "utf-8")) as AgentDefinition;

      // 缺 modelId → 补上（历史配置升级路径）
      const withModel: AgentDefinition = existing.modelId
        ? existing
        : { ...existing, modelId: fallbackModelId };
      const modelPatched = !existing.modelId;

      // 用户声明为自定义 → 不替换提示词，但补上的 modelId 要落盘
      if (withModel.custom === true) {
        if (modelPatched) {
          await fs.writeFile(defaultPath, JSON.stringify(withModel, null, 2), "utf-8");
        }
        return withModel;
      }

      // 仅同步提示词；内容一致则不写盘、不动时间戳
      const messages = DEFAULT_AGENT_DEFINITION.messages;
      const sameMsgs = sameMessages(withModel.messages ?? [], messages);
      if (sameMsgs && !modelPatched) return withModel;

      const updated: AgentDefinition = {
        ...withModel,
        messages,
        updatedAt: sameMsgs ? withModel.updatedAt : new Date().toISOString(),
      };
      await fs.writeFile(defaultPath, JSON.stringify(updated, null, 2), "utf-8");
      return updated;
    } catch (error) {
      // 文件不在 → 正常首次启动，走下面的初始化流程。
      // 读得到却读不出来（不是合法 JSON、权限不对）是另一件事：不能当成「没有这个文件」——
      // 下面的「目录里已有文件就返回 null」会让它静默消失，用户永远不知道自己的定义坏了
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    await fs.mkdir(agentsDir, { recursive: true });

    let existing: string[];
    try {
      const allFiles = await fs.readdir(agentsDir);
      existing = allFiles.filter((f) => f.endsWith(".json"));
    } catch {
      existing = [];
    }

    if (existing.length > 0) {
      return null;
    }

    const now = new Date().toISOString();
    const definition: AgentDefinition = {
      ...DEFAULT_AGENT_DEFINITION,
      createdAt: now,
      updatedAt: now,
    };

    await fs.writeFile(defaultPath, JSON.stringify(definition, null, 2), "utf-8");
    return definition;
  }

  /**
   * 确保 basePath/sub-agents/{DEFAULT_SUBAGENT_ID}.json 存在。
   */
  async ensureDefaultSubAgent(): Promise<AgentDefinition | null> {
    const subDir = join(this.basePath, "sub-agents");
    const defaultPath = join(subDir, `${DEFAULT_SUBAGENT_ID}.json`);

    // 不必先 `access`：`readFile` 在文件不在时自己抛 ENOENT
    try {
      return JSON.parse(await fs.readFile(defaultPath, "utf-8")) as AgentDefinition;
    } catch (error) {
      // 只有「本来就没有」才继续往下建；解析不了 / 读不出来要抛，不能当成「没有」
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    await fs.mkdir(subDir, { recursive: true });

    let existing: string[];
    try {
      const allFiles = await fs.readdir(subDir);
      existing = allFiles.filter((f) => f.endsWith(".json"));
    } catch {
      existing = [];
    }

    if (existing.length > 0) {
      return null;
    }

    const now = new Date().toISOString();
    const definition: AgentDefinition = {
      ...DEFAULT_SUBAGENT_DEFINITION,
      createdAt: now,
      updatedAt: now,
    };

    await fs.writeFile(defaultPath, JSON.stringify(definition, null, 2), "utf-8");
    return definition;
  }

  /**
   * 一对初始化：目录 + config.json + 默认 Agent + 默认 SubAgent + 默认 MCP。
   * 已有文件不会被覆盖。
   */
  async bootstrap(): Promise<{
    config: AppConfig;
    agent: AgentDefinition | null;
    subAgent: AgentDefinition | null;
  }> {
    await this.ensureDirs();
    // 阈值搬家：把老配置里模型行上的两条线落到 agent 文件里。
    // 顺序不能反 —— 必须先读**未归一**的那一份，归一之后模型行上就没有这一格了。
    const raw = await this.readRaw();
    if (raw) await this.ensureAgentThresholds(raw);

    // 再把配置读到当前形状（内含补位），从里面取 `defaultModel` 去补默认 Agent 的模型
    const config = await this.ensureDefaultConfig();
    this.knownModelIds = new Set((config.models ?? []).map((m) => m.id));
    const agent = await this.ensureDefaultAgent(config.defaultModel);
    const subAgent = await this.ensureDefaultSubAgent();
    await this.ensureDefaultMcpConfig();
    await this.ensureFactorySkills();
    return { config, agent, subAgent };
  }

  /**
   * 释放 / 同步出厂 Skill。
   *
   * 覆盖策略与 `syncManagedConfig` 同构：
   *   - 磁盘上不存在 → 写入出厂内容；
   *   - 存在且 frontmatter 标了 `custom: "true"` → 用户自有，原样保留；
   *   - 存在但未标 → 视为出厂托管，同步为当前版本内容（内容相同则不写盘）。
   *
   * @returns 实际写入的 Skill id 列表（内容未变化 / 用户自有 均不计入）
   */
  async ensureFactorySkills(): Promise<string[]> {
    const written: string[] = [];

    for (const skill of FACTORY_SKILLS) {
      const dir = join(this.basePath, "skills", skill.id);
      const file = join(dir, "SKILL.md");

      // 读不出来 ≠ 不存在：只有 ENOENT 才能当「还没释放过」，否则下面会拿出厂内容把它盖掉
      let existing: string | null = null;
      try {
        existing = await fs.readFile(file, "utf-8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          this.logger.error(
            `[ConfigManager] 出厂 Skill「${skill.id}」读不出来，本次不覆盖：${String(error)}`,
          );
          continue;
        }
      }

      // 用户声明自有 → 永不覆盖
      if (existing != null && isCustomSkill(existing)) continue;
      // 内容已一致 → 不重复写盘
      if (existing === skill.content) continue;

      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(file, skill.content, "utf-8");
      written.push(skill.id);
    }

    return written;
  }

  get mcpPath(): string {
    return join(this.basePath, "mcp.json");
  }

  /**
   * 确保 basePath/mcp.json 存在，三种情况分开（与 `config.json` / `host.json` 同一口径）：
   *
   * - 不存在 → 写入出厂默认 MCP 配置（含 socket-pty 与 chrome-devtools）。这是正常首启，
   *   不回调；
   * - 存在且解析得成对象 → 原样返回，不动用户的文件（哪怕里面全是用户自己的服务器）；
   * - 存在但坏了（读不了 / 不是 JSON / 不是对象 / 是数组）→ 恢复出厂：先把坏文件改名
   *   留档为 `mcp.json.broken`，再写回出厂默认配置，然后回调一次。
   *
   * @returns 当前生效的 MCP 配置原始内容
   */
  async ensureDefaultMcpConfig(): Promise<Record<string, unknown>> {
    const mcpPath = this.mcpPath;
    try {
      await fs.access(mcpPath);
    } catch {
      // 不存在 → 写入默认
      await this.ensureDirs();
      await this.writeJson(mcpPath, DEFAULT_MCP_CONFIG);
      return { ...DEFAULT_MCP_CONFIG };
    }

    // 存在：读不出来、解析不了、解析出来不是对象（含数组）都是同一档「坏」
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(await fs.readFile(mcpPath, "utf-8"));
    } catch {
      parsed = null;
    }
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }

    // 恢复出厂：先留一份残骸（用户会问「我原来那些服务器去哪了」），再写回出厂配置
    await this.archiveBroken(mcpPath);
    await this.writeJson(mcpPath, DEFAULT_MCP_CONFIG);
    await this.onRecovered?.(mcpPath);
    return { ...DEFAULT_MCP_CONFIG };
  }

  /**
   * 把坏掉的配置文件改名留档为 `<文件名>.broken`（`config.json` 与 `mcp.json` 同一口径）。
   *
   * 同名残骸已经在就带上时间戳（同一毫秒再撞上就补序号），免得把上一份残骸覆盖掉。
   */
  private async archiveBroken(path: string): Promise<void> {
    const base = `${path}.broken`;
    let target = base;
    for (let index = 0; await this.exists(target); index += 1) {
      target = index === 0 ? `${base}.${Date.now()}` : `${base}.${Date.now()}-${index}`;
    }
    await fs.rename(path, target);
  }

  private async exists(path: string): Promise<boolean> {
    try {
      await fs.access(path);
      return true;
    } catch {
      return false;
    }
  }

  /** 原子写 JSON 文件（先写 .tmp 再 rename，避免半成品）。 */
  private async writeJson<T>(path: string, data: T): Promise<void> {
    // 同上：`mkdir(recursive)` 幂等，不必先探测
    await fs.mkdir(dirname(path), { recursive: true });
    const tmpPath = path + ".tmp";
    await fs.writeFile(tmpPath, JSON.stringify(data, null, 2) + "\n", "utf-8");
    await fs.rename(tmpPath, path);
  }
}

/**
 * 出厂清单里有、配置里没有的端点补上，返回新数组。
 *
 * `apiKey` 显式留空：出厂定义里的那一格是占位，不是凭证 —— 即便哪天出厂文件里写了什么，
 * 也不该被当成用户的密钥灌进配置里。已有端点一个都不动（同一份对象原样带出），用户自己建的
 * 端点也原样留在前面，补上来的按出厂顺序追加在末尾。
 *
 * 删掉一个出厂端点之后它下次启动会回来：端点表里没有哪一格记着「用户删过这个 id」。
 * 要记住那件事得另加一格（比如 `removedEndpoints`），而那是另一种决定。
 */
export function withFactoryEndpoints(
  existing: readonly EndpointDefinition[],
): EndpointDefinition[] {
  const present = new Set(existing.map((endpoint) => endpoint.id));
  const appended = (DEFAULT_APP_CONFIG.endpoints ?? [])
    .filter((endpoint) => !present.has(endpoint.id))
    .map((endpoint) => ({ ...endpoint, apiKey: "" }));
  return appended.length === 0 ? [...existing] : [...existing, ...appended];
}

/**
 * 同步出厂托管的那两份清单：模型（含图片模型）与端点。
 *
 * 模型（与默认 Agent 的 custom 机制一致）：
 * - 未标 `custom: true` 的 InboxEntry → 由 SDK 托管，从结果中移除，改用 defaults 中的最新定义；
 * - 标了 `custom: true` 的 InboxEntry → 用户自有，原样保留；与出厂定义同 id 时用户版本优先；
 * - 默认模型 ID（defaultImageModel / defaultMigrationModel）
 *   在合并后若已不存在 → 回退到出厂默认，避免悬空引用。
 *
 * `defaultModel`（三级解析的全局兜底）不在这里校验、也不在这里改写：它指向一个已被删掉
 * 的模型时，`createAgent` 会在真要跑的时候报 `ModelDefinition "x" not found` —— 那时用户看得见自己
 * 刚删了什么；而在这里默默换成别的模型，只会让「我明明没改它」变成一宗悬案。
 *
 * 端点：只补缺，不动已有的。出厂清单里有、配置里没有同 id 的那一条追加到末尾（`apiKey` 留空，
 * 等用户自己填）；同 id 已经在那儿的，`apiKey`、`capabilities`、用户加的 `headers` 一个字段都不改。
 * 补这一手的原因：模型清单是整份托管的，出厂新增一个端点往往伴随一批模型；端点不补的话那些模型
 * 就指着一条不存在的端点 —— 选择器里看得见、跑起来 `createModel` 报「端点没配」，而客户端
 * 没有任何一处能把那条端点变出来。
 */
/**
 * 这个端点是不是目录里的（代码里出厂的那几个）。
 *
 * 归它管的意思：端点上那些模型由代码给事实，用户不能增删改 —— 那是发版动作，不是配置动作。
 * 宿主写模型前问它，客户端画面板前也问它，两边问同一句。
 */
export function isCatalogEndpoint(endpointId: string): boolean {
  return DEFAULT_APP_CONFIG.endpoints.some((endpoint) => endpoint.id === endpointId);
}

export function syncManagedConfig(config: AppConfig): AppConfig {
  /**
   * 这一条模型归谁：端点是不是目录里的那一个。
   *
   * 目录端点的模型是事实（线上名、族、窗口、上限、模态、档位），全部由代码给，用户那条同 id 的
   * 旧行一律换成代码里的那份 —— 用户去改它们只会造成与代码漂移。自建端点（目录里没有这个 id）
   * 上的模型仍然是用户的：那种端点的模型名与窗口代码写不出来。
   *
   * 没有 `custom` 这种开关：归属是「端点认不认得」，不是一个用户能改的标记。
   */
  const catalogEndpoints = new Set(DEFAULT_APP_CONFIG.endpoints.map((endpoint) => endpoint.id));
  const pick = <T extends { endpointId: string }>(
    existing: T[] | undefined,
    defaults: T[],
  ): T[] => [
    ...defaults,
    ...(existing ?? []).filter((item) => !catalogEndpoints.has(item.endpointId)),
  ];

  const models = pick(config.models, DEFAULT_APP_CONFIG.models);
  const imageModels = pick(config.imageModels, DEFAULT_APP_CONFIG.imageModels ?? []);
  const endpoints = withFactoryEndpoints(config.endpoints ?? []);

  const modelIds = new Set(models.map((m) => m.id));
  const imageIds = new Set(imageModels.map((m) => m.id));
  const resolve = (
    id: string | undefined,
    ids: Set<string>,
    fallback: string | undefined,
  ): string | undefined => (id && ids.has(id) ? id : fallback);

  return {
    ...config,
    endpoints,
    models,
    imageModels,
    defaultImageModel: resolve(
      config.defaultImageModel,
      imageIds,
      DEFAULT_APP_CONFIG.defaultImageModel,
    ),
    defaultMigrationModel: resolve(
      config.defaultMigrationModel,
      modelIds,
      DEFAULT_APP_CONFIG.defaultMigrationModel,
    ),
  };
}

/**
 * 比较两段消息列表的提示词内容是否一致。
 *
 * 只比较 role 与 content，忽略 id 等每次生成都可能变化的字段，
 * 避免因 id 差异导致无意义的重复写盘与时间戳漂移。
 */
function sameMessages(a: AgentDefinition["messages"], b: AgentDefinition["messages"]): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (message, index) =>
      message.role === b[index].role &&
      JSON.stringify(message.content) === JSON.stringify(b[index].content),
  );
}

export {
  DEFAULT_AGENT_ID,
  DEFAULT_AGENT_DEFINITION,
  DEFAULT_MODEL_ID,
  DEFAULT_SUBAGENT_ID,
  DEFAULT_SUBAGENT_DEFINITION,
  DEFAULT_APP_CONFIG,
  DEFAULT_MCP_CONFIG,
  CONFIG_SUB_DIRS,
} from "./constants.js";
