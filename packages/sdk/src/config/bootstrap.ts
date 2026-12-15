/**
 * 数据根上那几份人可编辑文件的**首启播种**、**坏文件恢复**与**出厂托管同步**。
 *
 * `App.start()` 的第一件事就是它，理由只有一条：`config.reload()` 读的是盘上那份字节，写坏的
 * 那一刻它只会把错抛给启动那一步。放在读之前，坏文件先被改名留档再写回出厂那份，于是宿主总能
 * 起得来，而用户原来那份还在（`<名字>.broken`）。
 *
 * 三件事，各一条口径。四份文件的正文都不是这里的：它们由装配方交进根里（`AppDeps.seed`，`TRD.md §12`
 * 的那一份默认实现），这一层只负责「把交进来的那一份落到盘上、向它对齐」。
 *
 * 1. **播种（缺就写一份出厂默认）**：`config.json`、`agents/<出厂那条的 id>.json`、`mcp.json` 不在就写。
 *    定义那一份还多一条旧版的规矩 —— 目录里已经有别的 `.json` 时不写，一份自己整理过的定义目录
 *    不该被塞进一条出厂助手。
 * 2. **恢复（坏文件改名留档，再写回出厂那份，记一句，再让上层推一条通知）**：读不出来、解析不了、
 *    解析出来不是对象（含数组）都算「坏」。留档不是为了兜底，是为了数据：一份 `config.json` 一恢复，
 *    用户的端点与密钥就全没了，残骸是唯一能查回「我原来配了什么」的地方。同名残骸已经在就带上时间戳
 *    （同一毫秒再撞上就补序号），不许把上一份残骸覆盖掉。
 * 3. **同步（托管的那几格对齐出厂）**：`config.json` 走 `normalize.ts` 的两趟；`agents/<出厂那条的
 *    id>.json` 只同步提示词（`messages`），其余字段一个不动，标了 `custom: true` 的一个字节都不碰。
 *
 * **幂等**是硬要求：反复启动不许产生重复行、不许反复改名。所以写盘只在「内容真的要变」时发生 ——
 * 同步结果与磁盘原文逐字相同就不写（时间戳也就不漂），残骸只在这一趟真的读到坏文件时才改一次名
 * （改完那一份文件名已经恢复出厂，下一趟读到的是好的）。
 *
 * 四份文件里有三份带 `"version": 2` 那一格（`config.json`、默认 Agent、默认 Sub-Agent）：它写的是
 * **数据的代，等于 `@ai-zen/agents-sdk` 的主版本**（`app/generation.ts`），写的时候盖上、读的时候
 * 判它。那一判与「坏文件」是**两条路**：
 *
 * - **坏了**（读不出 / 不是 JSON / 不是对象）→ 改名留档 + 写回出厂（上面第 2 条）；
 * - **不是这一代的**（那格缺着、或者不是 2）→ **拒读**，不归档、不覆盖、不重新播种：一份别人的文件
 *   不能因为「读不懂」就被我们换成自己的。这一条在这一层是**往上抛**（宿主起不来，那行字就是那句话），
 *   因为盘上那一层（`<数据根>/v2/`）是我们自己的地方，里面的一份旧代文件只可能是被放错的那一份。
 *   `mcp.json` 不在此列（那一份的 `version` 不由这一代定，`app/generation.ts`）。
 *
 * 这里用 fs 而不是 `AppDeps.config` 那个读写口：改名留档要一个路径，而 `ConfigFile` 只有读与写。
 * 那条读写口仍然是**读到内存**的那一份的唯一入口（`Config` 只认它）；这一层管的是**盘上**那一份。
 */
import { access, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { Paths } from "../app/App.js";
import type { Clock, Log } from "../app/ports.js";
import type { Translator } from "../app/i18n/index.js";
import { describe } from "../app/document.js";
import { ownGenerationProblem, stamped } from "../app/generation.js";
import type { FactoryAgentDefinitionDocument, FactoryDocuments } from "../app/seed.js";
import { mcpFilePath } from "../plugins/mcp/discover.js";
import type { NewNotice } from "../notice/Notices.js";
import { normalizeConfig, syncManagedConfig } from "./normalize.js";

/**
 * 一份文件这一趟的结局。
 *
 * - `seeded`：原来没有，写了一份出厂默认；
 * - `recovered`：原来那份读不出来，已改名留档，写回了出厂默认；
 * - `synced`：原来那份在，托管的那几格被同步成了出厂值（定义那一份是提示词被同步）；
 * - `kept`：原来那份在，且这一趟什么都不用改（用户自有 / 已经一致）；
 * - `skipped`：该播种但没播 —— 目录里已经有别的定义，不塞进第二条。
 */
export type BootstrapOutcome = "seeded" | "recovered" | "synced" | "kept" | "skipped";

/**
 * 这一趟对每一份文件做了什么。宿主只读那几句 stderr 与 `archived`（它折成那条通知）；用例与脚本
 * 读这一份。
 */
export interface BootstrapReport {
  readonly config: BootstrapOutcome;
  readonly agent: BootstrapOutcome;
  /** 出厂那份默认子代理（`sub-agents/sub-agent-default.json`） */
  readonly subAgent: BootstrapOutcome;
  readonly mcp: BootstrapOutcome;
  /** 被改名留档的坏文件：原名与残骸。与 `recovered` 一一对应 */
  readonly archived: readonly { readonly path: string; readonly archived: string }[];
}

/** 恢复出厂那条通知的码：客户端按它做条件判断，文案改几次这一格不动 */
export const CONFIG_RECOVERED_NOTICE_CODE = "config_recovered";

/**
 * 把这一趟改名留档的那几份折成一条给用户看的通知（全局的那一种：它不属于任何一段会话）。
 *
 * 一件事只说一条：一次启动里可能配置与定义同时坏（同一个盘掉电就是这样），逐份各推一条会把提示
 * 栏位刷满，而用户要做的动作只有一个 —— 去看那一份残骸。所以句子里逐份点名「哪个文件、残骸叫什么」。
 *
 * `durationMs` 取这一域既有的那一档（`plugins/guard/Guard.ts` 撞线那一条也是 `null`）：永久，留到用户自己
 * 清 —— 盘上少了一份自己写过的配置，这件事不能过一会儿就自己消失。
 *
 * 只在**真的有坏文件**时才会被调用（`archived` 非空）；首启播种与出厂同步是每一次启动的常态，
 * 不为它们推通知，于是第二次启动一条都不多推。
 *
 * 翻译口由调用方递进来（根在起来那一刻递的是 `app.translator.t`）：这一份是纯函数，不自己去问配置。
 */
export function configRecoveredNotice(
  archived: readonly { readonly path: string; readonly archived: string }[],
  t: Translator,
): NewNotice {
  const sentences = archived.map(({ path, archived: remains }) =>
    t("「{path}」读不出来，已改名留档为「{archived}」，并按出厂默认写回", {
      path,
      archived: remains,
    }),
  );
  return {
    level: "warning",
    code: CONFIG_RECOVERED_NOTICE_CODE,
    durationMs: null,
    // 分隔符与句号也过一道翻译口：英文里那两句用 `; ` 与 `.` 拼，中文里是 `；` 与 `。`
    message: `${sentences.join(t("；"))}${t("。")}`,
  };
}

/** 一份文件的读法：三种结局，不含「坏在哪」以外的判断 */
type ReadOutcome =
  | { readonly kind: "missing" }
  | { readonly kind: "broken"; readonly why: string }
  | { readonly kind: "document"; readonly document: Record<string, unknown> };

/**
 * 这一趟从根上要的那几格。
 *
 * 它们是参数而不是模块级的：播种这一步是根起来之前的第一件事（“谁在服务”还没有），但它依旧是根的
 * 一个动作，问时刻、记日志都跟根上别处一样从同一处取 —— 两处各读一份系统钟，残骸文件名的唯一性
 * 与行上的时间戳就不一定是同一只钟了。
 */
export interface BootstrapDeps {
  readonly clock: Clock;
  /** 日志那一格：残骸留档、读不懂的那份文件都记在这里 */
  readonly log: Log;
}

/**
 * 把一份数据根收拾到「起得来」：目录、`config.json`、默认 Agent、`mcp.json`。
 *
 * `seed` 是装配方交进来的那一份出厂清单（`App.seed`）：播的就是它那四份，sdk 自己不内置一份。
 *
 * 次序不敏感（这四份文件互不读对方），但全部做完才交回 —— 调用方要的是「这一趟都收拾完了」。
 */
export async function bootstrapDataRoot(
  paths: Paths,
  seed: FactoryDocuments,
  deps: BootstrapDeps,
): Promise<BootstrapReport> {
  const archived: { path: string; archived: string }[] = [];

  await ensureDirs(paths);

  const config = await ensureConfig(paths, seed, archived, deps);
  const agent = await ensureDefaultAgent(paths.agentsDir, seed, archived, deps);
  const subAgent = await ensureDefaultSubAgent(paths.subAgentsDir, seed, archived, deps);
  // 数据根那一层 `mcp.json`：路径从读那一侧取（`discover.ts` 的同一张表），播种写的与读的必然是同一处
  const mcp = await ensureDefaultMcpConfig(
    mcpFilePath("user", paths.dataRoot, paths),
    seed,
    archived,
    deps,
  );

  return { config, agent, subAgent, mcp, archived };
}

/**
 * 数据根下要有的三个目录：根、`agents/` 与 `sub-agents/`。
 *
 * 只建会往里写东西的那三个：技能、用户工具那几层是「有就有、没有就没有」的发现，建一堆空目录只是
 * 替用户往他的数据根里塞东西。
 *
 * 根那一格建的是**这一代的目录**（`paths.generationDir`，`<数据根>/v2`），不是数据根：数据根是两代
 * 共用的那一层，这一代一个字节也不往它的第一层写。`agents/` 与 `sub-agents/` 在它下面，于是这一句
 * 连 `v2/` 一起建出来了。
 */
async function ensureDirs(paths: Paths): Promise<void> {
  await mkdir(paths.generationDir, { recursive: true });
  await mkdir(paths.agentsDir, { recursive: true });
  await mkdir(paths.subAgentsDir, { recursive: true });
}

/**
 * `sub-agents/sub-agent-default.json`：不在就播种，坏了就留档再播种。在就一个字节都不动。
 *
 * 与主 Agent 那一条的差别只有一处：**没有托管同步**。出厂子代理的模板是给「这台机器上还没有子代理」
 * 的那台宿主的起点，用户改过的提示词就是他的，不按出厂再校一遍 —— 主 Agent 那一条要同步是因为
 * 「默认助手」这个名字背后有一个确定的产品身份，而「一个通用子代理」不是（旧版对它们也是两种待遇：
 * 主定义 `ensure` 会同步、子代理只在缺的时候写一份，`constants.ts:301` 那一张目录表）。
 */
async function ensureDefaultSubAgent(
  subAgentsDir: string,
  seed: FactoryDocuments,
  archived: { path: string; archived: string }[],
  deps: BootstrapDeps,
): Promise<BootstrapOutcome> {
  // 文件名就是 id：交进来的那份子代理定义自己带着它（不在 sdk 里另写一个常量）
  const path = join(subAgentsDir, `${seed.subAgent.id}.json`);
  const read = await readJsonFile(path);

  if (read.kind === "missing") return seedDefinition(subAgentsDir, path, seed.subAgent);
  if (read.kind === "broken") {
    const kept = await archiveBroken(path, deps.clock);
    archived.push({ path, archived: kept });
    deps.log.warn(
      `[config] Cannot read "${path}": ${read.why}; archived as "${kept}" and wrote the factory default sub-agent`,
    );
    await writeDefinition(path, seed.subAgent);
    return "recovered";
  }
  refuseForeign(path, read.document);
  return "kept";
}

/**
 * `config.json`：不在就播种；坏了就留档再播种；在就把托管那几格同步回出厂值。
 *
 * 同步的判据是**逐字比**（同步结果与磁盘原文的 JSON 一模一样就不写）：不这么写，每次启动都会因为
 * 键的次序或者时间戳漂一次，用户的文件就成了每次开机都被改一遍的东西。
 *
 * 要 `paths` 而不是只要 `config.json` 那一个路径：`defaultAgent` 那一格只有「出厂那一条定义在不在
 * 盘上」才能定要不要补（`normalize.ts` 文件头最后一段），而那一层不读盘。
 */
async function ensureConfig(
  paths: Paths,
  seed: FactoryDocuments,
  archived: { path: string; archived: string }[],
  deps: BootstrapDeps,
): Promise<BootstrapOutcome> {
  const path = paths.configFile;
  const read = await readJsonFile(path);

  if (read.kind === "missing") {
    await writeJsonFile(path, stamped(seed.config));
    return "seeded";
  }
  if (read.kind === "broken") {
    const kept = await archiveBroken(path, deps.clock);
    archived.push({ path, archived: kept });
    deps.log.warn(
      `[config] Cannot read "${path}": ${read.why}; archived as "${kept}" and wrote the factory default`,
    );
    await writeJsonFile(path, stamped(seed.config));
    return "recovered";
  }

  // 不是这一代的：拒读。不归档、不覆盖、不重新播种 —— 那一套是给「坏了」的（上面两支），
  // 一份别人的文件不能因为「读不懂」就被换成自己的
  refuseForeign(path, read.document);

  const synced = syncManagedConfig(
    normalizeConfig(read.document, seed.config),
    { factoryAgentPresent: await exists(join(paths.agentsDir, `${seed.agent.id}.json`)) },
    seed.config,
  );
  if (JSON.stringify(synced) === JSON.stringify(read.document)) return "kept";
  await writeJsonFile(path, stamped(synced));
  return "synced";
}

/**
 * `agents/default.json`：不在就播种，坏了就留档再播种，在就只同步提示词。
 *
 * - 标了 `custom: true` → 用户声明为自定义，一个字节都不动；
 * - 没标 → 把 `messages` 换成出厂那一份，其余字段（名字、权限、`modelId`、两条用量线）原样留着；
 *   提示词已经一致就不写盘（时间戳不漂）；
 * - 这里**不碰 `modelId`**，一格都不写：出厂不预设模型 —— 缺的就是缺的，解析时落到
 *   `config.defaultModel` 那一级。老配置里已经绑了模型的照旧留着，那是用户实际在用的。
 */
async function ensureDefaultAgent(
  agentsDir: string,
  seed: FactoryDocuments,
  archived: { path: string; archived: string }[],
  deps: BootstrapDeps,
): Promise<BootstrapOutcome> {
  // 文件名就是 id：交进来的那份定义自己带着它
  const path = join(agentsDir, `${seed.agent.id}.json`);
  const read = await readJsonFile(path);

  if (read.kind === "missing") return seedDefinition(agentsDir, path, seed.agent);
  if (read.kind === "broken") {
    const kept = await archiveBroken(path, deps.clock);
    archived.push({ path, archived: kept });
    deps.log.warn(
      `[config] Cannot read "${path}": ${read.why}; archived as "${kept}" and wrote the factory default agent`,
    );
    await writeDefinition(path, seed.agent);
    return "recovered";
  }

  refuseForeign(path, read.document);

  if (read.document.custom === true) return "kept";

  const messages = seed.agent.messages;
  if (sameMessages(read.document.messages, messages)) return "kept";
  await writeJsonFile(path, stamped({
    ...read.document,
    messages,
    updatedAt: new Date().toISOString(),
  }));
  return "synced";
}

/**
 * `mcp.json`（数据根那一层）三种情况分开，与 `config.json` 同一口径：
 *
 * - 不存在 → 写入出厂默认（socket-pty 与 chrome-devtools），这是正常首启；
 * - 存在且解析得成对象 → 原样不动（哪怕里面全是用户自己的服务器）；
 * - 存在但坏了（读不出 / 不是 JSON / 不是对象 / 是数组）→ 先把坏文件改名留档为 `mcp.json.broken`，
 *   再写回出厂默认，并记一句。
 *
 * 这一格补上之后，「宿主第一次起来时一台 MCP 服务器都没有」不再是常态：`McpConfig.reload()` 那
 * 一路读到的是刚播下的这份，`discover.ts` 里「坏文件只记一句、当空层」的那条路也就不再是唯一
 * 的交代方式 —— 坏掉的那一份在这之前已经被改名留档了。
 */
async function ensureDefaultMcpConfig(
  path: string,
  seed: FactoryDocuments,
  archived: { path: string; archived: string }[],
  deps: BootstrapDeps,
): Promise<BootstrapOutcome> {
  const read = await readJsonFile(path);

  if (read.kind === "missing") {
    await writeJsonFile(path, seed.mcp);
    return "seeded";
  }
  if (read.kind === "broken") {
    const kept = await archiveBroken(path, deps.clock);
    archived.push({ path, archived: kept });
    deps.log.warn(
      `[config] Cannot read "${path}": ${read.why}; archived as "${kept}" and wrote the factory default`,
    );
    await writeJsonFile(path, seed.mcp);
    return "recovered";
  }
  return "kept";
}

/**
 * 写一份出厂定义：目录里一个 `.json` 都没有才写，已经有别的定义就不碰（交回 `skipped`）。
 * 这条规矩是旧版的：一份自己整理过的定义目录，不该因为缺 `default.json` 就被塞进一条出厂助手。
 */
async function seedDefinition(
  dir: string,
  path: string,
  template: FactoryAgentDefinitionDocument | Record<string, unknown>,
): Promise<BootstrapOutcome> {
  await mkdir(dir, { recursive: true });
  const existing = await readdir(dir).catch(() => [] as string[]);
  if (existing.some((file) => file.endsWith(".json"))) return "skipped";
  await writeDefinition(path, template);
  return "seeded";
}

/** 一份定义落盘：`createdAt` / `updatedAt` 是写盘那一刻的事实，不在模板里；`version` 是这一代的印记 */
async function writeDefinition(
  path: string,
  template: FactoryAgentDefinitionDocument | Record<string, unknown>,
): Promise<void> {
  const now = new Date().toISOString();
  await writeJsonFile(path, stamped({ ...template, createdAt: now, updatedAt: now }));
}

/**
 * 盘上那一份不是这一代的 → 当场拒（把那一句原样往上抛）。
 *
 * 只有 `config.json`、默认 Agent、默认 Sub-Agent 这三份过这一道：它们都在 `<数据根>/v2/` 下，
 * 那一层是我们自己的地方。`mcp.json` 不过（那五层链的 `version` 不由这一代定）。
 *
 * 为何是抛而不是「改名留档再播种」：那一条是给「坏了」的 —— 一份读不出来的我们自己的文件，用户还是
 * 想要回他写的内容；而一份**别人的**文件，归档与覆盖都是我们替它做的决定。抛出来之后那一行字就是
 * 人能看的那一句（宿主的命令行把 `start()` 的错原样打到 stderr，退出码 1）。
 */
function refuseForeign(path: string, document: Record<string, unknown>): void {
  const problem = ownGenerationProblem(document, path);
  if (problem !== null) throw new Error(problem);
}

/** 读一份 JSON 文件：不在 / 坏 / 一份对象文档，三种结局 */
async function readJsonFile(path: string): Promise<ReadOutcome> {
  let text: string;
  try {
    text = await readFile(path, "utf-8");
  } catch (cause) {
    if (isMissing(cause)) return { kind: "missing" };
    return { kind: "broken", why: describe(cause) };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    return { kind: "broken", why: `it is not valid JSON (${describe(cause)})` };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { kind: "broken", why: "it is not a JSON object" };
  }
  return { kind: "document", document: parsed as Record<string, unknown> };
}

/**
 * 把坏掉的那一份改名留档为 `<名字>.broken`。
 * 同一份残骸已经在就带上时间戳（同一毫秒再撞上就补序号），上一份残骸不许被覆盖 ——
 * 残骸是数据，不是垃圾桶。
 */
async function archiveBroken(path: string, clock: Clock): Promise<string> {
  const base = `${path}.broken`;
  let target = base;
  for (let index = 0; await exists(target); index += 1) {
    target = index === 0 ? `${base}.${clock.now()}` : `${base}.${clock.now()}-${index}`;
  }
  await rename(path, target);
  return target;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * 原子写一份 JSON：先写同目录的临时文件再 `rename`，免得留下半份配置。
 * 末尾补一个换行是给人看的（拿编辑器打开与 diff 都少一桩噪音）。
 *
 * 导出是给**配置写面**用的：`Config.patch()` 走 `AppDeps.config.write`，宿主那个写口
 * （`packages/host/src/index.ts` 的 `configFileAt`（模块私有））落盘时就调这一处 —— 全仓只有一份「临时文件 +
 * rename」，写配置与写 `mcp.json` / 定义不各写各的。谁要往数据根上写一份 JSON，都用它。
 */
export async function writeJsonFile(path: string, document: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, "utf-8");
  await rename(temporary, path);
}

/**
 * 比两段提示词是不是同一份：只比 `role` 与 `content`，忽略 `id` 一类每次生成都可能变的字段 ——
 * 旧版同一处判据（`ConfigManager.ts` 的 `sameMessages`）。比错了方向的代价是每次启动都写一次盘，
 * 用户的定义文件因此每次开机都被改一遍。
 */
function sameMessages(existing: unknown, factory: readonly { role: string; content: string }[]) {
  if (!Array.isArray(existing) || existing.length !== factory.length) return false;
  return factory.every((message, index) => {
    const row = existing[index];
    if (typeof row !== "object" || row === null) return false;
    const current = row as Record<string, unknown>;
    return (
      current.role === message.role &&
      JSON.stringify(current.content) === JSON.stringify(message.content)
    );
  });
}

function isMissing(cause: unknown): boolean {
  return (cause as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

