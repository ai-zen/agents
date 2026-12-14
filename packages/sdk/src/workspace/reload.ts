/**
 * 刷新一个项目：把它的能力按磁盘现状重新读一遍，并把「这一趟实际看见什么」交回给调用方。
 *
 * 旧版那一份叫 `runtime.scope.reload`（`reference/agents/packages/host/src/modules/api/scope.ts:35`
 * → `runtime/Scopes.ts:168` 的 `refreshAll()` → 每个容器 `scope/Scope.ts:171` 的 `refresh()`：
 * 先取一次配置、再把每个插件的 `discover()` 跑一遍）。新树没有 `Scope` 那一层，「容器刷新」在这里
 * 的语义就是「这个项目的重新发现」—— 所以名字叫 `workspace.reload`，粒度是项目行上那个 `cwd`。
 *
 * 三件事，一次调用全做完（次序照旧版 `Scope.refresh` 的那一段注释：先把世界换成新的，再让来源看它）：
 *
 * 1. **重读盘上核心自己那两份**：`config.reload()` / `definitions.load()`。两份各自成句、各自收口：
 *    一份读不动，另一份照做，那个项目此后仍按旧的那一份跑，回执里说得出来是哪一份。**别的盘上
 *    那一份归它的主人**：模块自己那几份盘上的名单不在这里 —— 模块订阅那一条事实
 *    `workspace.refreshed`（`TRD.md` §6.1 的 `on` 那一口，这一条过程发的），自己重读自己那几份。
 *    核心不出现任何模块名（§9 末句），所以这一层既不按名字取模块，也不给「重读贡献」留一个口：
 *    宽窄只到容器，别的一律是模块自己的事。
 * 2. **重新发现这个项目的来源**：**先忘掉、再读** —— 对这个 `cwd` 的每个来源先 `forget(cwd)`（契约
 *    `Source.forget`，只有这一处调），再跑 `discover(cwd)`（各来源自己那几层盘上的名单都在里面）。
 *    不先忘掉，有按目录缓存的来源就会把这一趟当成「这个目录发现过了」（`discover` 的契约原本是
 *    「第二次不再来」，理由是不为每次装配重扫盘 —— 那条代价仍然不付，因为装配不调 `forget`）。
 *    连接该断的那几条不在这一层算：谁手里握着连接，谁才知道哪些条目指的是它，对账写在那个来源
 *    自己的 `discover` 里，这里一个字的连接逻辑都不写（第二份真相：什么时候断、断谁，两处迟早
 *    不一样）。
 * 3. **交账**：回执要说清这一趟看见了什么 —— 逐来源的候选数（按维）、配置与定义的内容变没变，
 *    以及「变了什么」的那几句。只回一个 `{}` 的话，调用方没法回答「刷新完到底变了什么」
 *    （账 5.20 的那句「`/reload` 会交账」）。
 *
 * **它不做什么**（这一条与新树比旧版省的那一层是同一件事）：
 *
 * - **不重建会话**：装配是每次唤醒现算的（`Assembly.ts` 文件头），所以「下一次装配看到新的东西」
 *   自动成立，不必在刷新这一拍把谁重装一遍；
 * - **不中断在途的那一轮**：这里不碰任何活着的执行体，也不动闸位；
 * - **不叫醒没唤醒的会话**：刷新的对象是项目的能力来源，不是会话；
 * - **不为了刷一次而先造一个活物**：没人用过的目录没有 `Workspace`（`Workspaces.open` 才造），这一条
 *   照旧只跑「按目录的发现」，回执里 `live: false` 说清没有东西需要重装（旧版 `Scopes.refreshAll`
 *   的同一句：「只刷已经造好的，为了能刷一次而先造一个，等于凭空多装一份能力」）；
 * - **不替模块记它的账**：模块自己那几份读成没读成、它自己那一份东西断没断，都不进这张回执 ——
 *   回执是核心那两份的账，模块的账由模块自己说（订阅那一条事实，或者写日志）。
 *
 * **`forget` 是这一条与契约之间唯一的接缝**，三条边界写清楚免得它被借去别处用：
 *
 * - 只有「有人显式要求重读」（也就是这一条过程）调它；`Assembly` 与 `Workspaces.open` 都不调 ——
 *   所以「每次唤醒装配一次」那条常见路径上仍然是「一个目录发现一次」，四层技能目录与两层工具目录
 *   不会被每段会话重扫一遍；
 * - 忘掉之后**必须**紧跟一次 `discover`（这里就是）；只忘不读，那个目录的能力会在下一次装配里
 *   空一趟 —— 那一趟装配不是「盘上什么都没有」，只是没人去读；
 * - 用户工具那一处的「重读」只到重新 `import()` 为止（ESM 按 URL 缓存模块，改文件字节不会重跑顶层，
 *   `usertools/UserToolSource.ts` 的 `forget` 里写着这条边界）。技能那一处是真的重新读字节。
 *
 * 这里会出什么错：把「刷新」做成「重建一切」（拆容器、重建会话、动闸位）——那会掐掉在途的轮次；
 * 或者为了「回执里什么都有」把某个模块自己那一份也搬进来（那就是核心认识了一个模块名，§9）；
 * 或者为了「刷得干净」在装配那一侧也调 `forget`（每次唤醒重扫两个目录树）。
 */
import type { ModelDeclaration } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import type { Log } from "../app/ports.js";
import { dimensionSchema, type Dimension } from "../definition/Permissions.js";
import { describe } from "../app/document.js";
import { HostError } from "../link/hostError.js";
import type { Candidates } from "./Sources.js";

/**
 * 数候选时交给 `candidates` 的那一份「模型声明」。**它不是任何一台真模型**：
 *
 * - `candidates` 只报来源手上的名单，可用性那两道筛（域、模型能不能收这类输入）在装配那一趟才判
 *   （`Assembly.ts` 的 `availabilityOf`），所以这里给什么模型都不改变候选**名单**；
 * - 给一份「什么都能收」的而不是配置里默认那台：刷新前后两个读数必须可比，而默认模型恰好在这一趟
 *   被 `config.reload()` 换掉时，读数会为了一个与盘上能力无关的原因而变。冒充一台模型是另一件错事，
 *   所以它也不叫任何真模型的名字。
 */
const COUNTING_DECLARATION: ModelDeclaration = { input: ["text", "image", "file"], tools: true };

/** 权限那四维（`definition/Permissions.ts` 的 `dimensionSchema`）：候选与读数都按这一张字表记 */
const DIMENSIONS: readonly Dimension[] = dimensionSchema.options;

/**
 * 核心自己那两份盘上的文件，各自成一个「读成了没有」。这一格也就是 `reread` 的两个键与
 * `errors[].stage` 的取值域 —— 两处同一套名字，抄成两份的话漏一份就有一个 `stage` 指不到 `reread`。
 */
export const REREAD_STAGES = ["config", "definitions"] as const;

export type ReloadStage = (typeof REREAD_STAGES)[number];

/**
 * 这一片从根上拿的那几格：项目那一对表、两份盘上的文件、来源登记表、事件总线。
 *
 * 没有模块容器那一格：这一条不按名字取任何模块（§9 末句：核心不出现模块名）。模块自己那一份
 * 盘上的东西，由模块订阅 {@link WorkspaceReloadReport} 之后发的那一条事实自己去读。
 */
export type WorkspaceReloadDeps = Pick<
  App,
  "workspaces" | "config" | "definitions" | "sources" | "events" | "sessions" | "log"
>;

/**
 * 按维记的那些候选数：键就是权限那四维（`tools` / `skills` / `subagents` / …），逐维一个数。
 *
 * 按维记而不是给「技能几条、用户工具几条、某一样东西几条」各开一格：那三格是照着今天的几颗插件
 * 写死的名字，而这一层不该认识任何一颗插件（§9 末句）—— 四维是核心自己的字表，装配与拒绝理由里
 * 用的也是它（`definition/Permissions.ts`），所以这里是同一份口径。
 */
export type ReloadCounts = Readonly<Record<Dimension, number>>;

/** 一个来源这一趟报上来几条候选（按维计），以及这一趟它的发现抛错了没有 */
export interface ReloadedSource {
  readonly id: string;
  readonly counts: ReloadCounts;
  /** 这一趟它的 `discover` 抛错、被跳过（那一句在 stderr）：它报的是上一趟留下的候选 */
  readonly failed: boolean;
}

/**
 * 一次刷新的回执。旧版那份是三格（`scope.ts:14-18` 的 `{total, refreshed, failed[cwd,reason]}`），
 * 那是「一批容器」的账；这里只有一个项目，于是三格换成「这个项目看见了什么」：
 *
 * - `reread` / `errors`：核心自己那两份盘上的文件各读成了没有，没成的各自一句原因（旧版 `failed[]`
 *   的那一格）；模块自己那几份不在这两格里（理由见文件头「不替模块记它的账」）；
 * - `sources` / `available`：逐来源的候选数与按维的合计，`before` 是刷新之前那一刻的同样那几个数；
 * - `contents`：配置与定义那两份的内容变没变（改一声名字、改一格配置都在这两位上分得开）；
 * - `changed` / `changes`：「变了什么」—— 调用方据此说得出「刷新完到底变了什么」，不是对着一个
 *   `ok` 猜。
 */
export interface WorkspaceReloadReport {
  readonly workspaceId: string;
  readonly cwd: string;
  /** 刷新之前这个项目有没有活物（有没有人在用它）。false 时没有东西需要重装，`available` 仍是盘上现状 */
  readonly live: boolean;
  readonly reread: Readonly<Record<ReloadStage, boolean>>;
  readonly errors: readonly { readonly stage: ReloadStage; readonly reason: string }[];
  readonly sources: readonly ReloadedSource[];
  readonly available: ReloadCounts;
  /** 刷新之前那一刻的同样那几个数：与 `available` 同一口径，所以两个数一比就是「变没变」 */
  readonly before: ReloadCounts;
  readonly contents: {
    readonly config: boolean;
    readonly definitions: { readonly count: number; readonly changed: boolean };
  };
  readonly changed: boolean;
  /** 变了什么，一句一条；没变就是空数组（调用方原样显示得出来，不必自己拼） */
  readonly changes: readonly string[];
}

/**
 * 刷一个项目。项目行不在就是 `not-found`（刷新一个不存在的项目等于替它凭空造一份能力）。
 *
 * 回执里那一格 `live` 说的是**这一趟之前**有没有活物：没有的话这一趟仍然把按目录的发现跑了一遍
 * （回执才答得出「下次唤醒会看见什么」），但一个会话、一把工具都没装 —— 装配是下一次唤醒的事。
 */
export async function reloadWorkspace(
  app: WorkspaceReloadDeps,
  workspaceId: string,
): Promise<WorkspaceReloadReport> {
  const row = app.workspaces.row(workspaceId);
  if (row === undefined) {
    throw new HostError(
      "not-found",
      "workspace-missing",
      `重装不了项目「${workspaceId}」：库上没有这一行`,
      { entity: "workspace", workspaceId },
    );
  }
  const cwd = row.cwd;

  // 这个项目的发现还在跑就先等它跑完：来源那几张表按目录记，两趟交错会把「上一次」比对错。
  // 打不开的那一个（发现抛错）不算活物 —— 它本来也没有东西可重装，`open` 那边已经清过记录了
  const opened = app.workspaces.get(workspaceId);
  const liveWorkspace =
    opened === undefined
      ? undefined
      : await opened.then(
          (workspace) => workspace,
          () => undefined,
        );
  const live = liveWorkspace !== undefined;

  // ① 刷新之前的读数。来源报的候选、配置与定义两份内容 —— 都在动手之前取，「变了什么」才有得比
  const before = readingsOf(app, cwd, new Set<string>());
  const configBefore = snapshot(app.config.read());
  const definitionsBefore = snapshot(app.definitions.documents());

  // ② 重读核心自己那两份，各自成句：一份读不动，另一份照做（旧版 `Scopes.refreshAll` 也是逐个收口）
  const errors: { stage: ReloadStage; reason: string }[] = [];
  const reread = {
    config: await rereadStage("config", () => app.config.reload(), errors, app.log),
    definitions: await rereadStage("definitions", () => app.definitions.load(), errors, app.log),
  };

  // ③ 重新发现这个项目的来源。**先忘掉再读**：有按目录缓存的来源（技能四层、用户工具两层）会把
  // 「这个目录发现过」当成「不用再读」（`Source.forget` 那一格，契约上写着 `discover` 「第二次不再来」），
  // 不先忘掉这一趟对它们就是空转。忘掉只有这一处调 —— 装配那一侧永远不调，所以每次唤醒仍然只发现一次。
  // 活物自己那一格 `discovered` 一并忘掉（`Workspace.forget`），否则它还会说「这个目录发现过了」。
  liveWorkspace?.forget();
  const failed = new Set<string>();
  for (const source of app.sources.list()) {
    // 没有按目录缓存的来源不实现 `forget`：它每次 `discover` 都自己重读
    source.forget?.(cwd);
    try {
      await source.discover(cwd);
    } catch (cause) {
      failed.add(source.id);
      app.log.warn(
        `Source "${source.id}" failed to discover "${cwd}": ${describe(cause)}; skipped`,
      );
    }
  }

  // ④ 刷新之后的读数，与 ① 逐格比
  const after = readingsOf(app, cwd, failed);
  const contents = {
    config: snapshot(app.config.read()) !== configBefore,
    definitions: {
      count: app.definitions.documents().length,
      changed: snapshot(app.definitions.documents()) !== definitionsBefore,
    },
  };

  const changes = describeChanges(before.counts, after.counts, contents);
  const changed = changes.length > 0;

  /**
   * ⑤ 把这个项目里**活着**的会话按新发现重装一遍（`TRD.md` §5.4：「刷新之后重装活着的会话是核心行为，
   * 不是插件」——否则刷新只对「下一次唤醒」有效，而那一次可能永远不来）。
   *
   * 它落在这一趟的最后、读数之后：读数要说的是「盘上变成了什么」，而重装是「谁的手上跟着换」。
   * 回执里**不**多一格：这个数只进下面那条事件与调用方自己那份账。一段会话装不上只跳过他，不连累
   * 其余几段。
   */
  const seated = await app.sessions.reassemble(workspaceId);

  // 一条事实：这一段刷新完了。这是模块自己那一份盘上的东西**唯一**的重读时机（`TRD.md` §6.1 的
  // `on` 那一口：观察一件已经发生的事）—— 核心不认识任何一个模块，所以它只把「这个项目刷新了」
  // 说出来，谁来听、听完读什么，是听的人自己的事。
  // 这一句在 `reassemble` 之后：听见「刷新完了」的人读到的世界，与装回会话手上的那一份是同一份
  app.events.emit({
    name: "workspace.refreshed",
    workspaceId,
    cwd,
    live,
    changed,
    available: { ...after.counts },
    // 这一趟重装了几段活着的会话（`0` 与「没有活物」是两件事：前者可能是有活物但都装不上）
    seated,
  });

  return {
    workspaceId,
    cwd,
    live,
    reread,
    errors,
    sources: after.sources,
    available: after.counts,
    before: before.counts,
    contents,
    changed,
    changes,
  };
}

/** 一张来源表此刻的样子：逐来源的候选数、按维的合计 */
interface Readings {
  readonly sources: readonly ReloadedSource[];
  readonly counts: ReloadCounts;
}

/**
 * 把每个来源问一遍候选。一个来源抛错只记一句、按「这个来源这一趟没有候选」记 —— 与 `Assembly.ts`
 * 里问候选那一处的处置同一条，认的不是第二套规则。
 */
function readingsOf(app: WorkspaceReloadDeps, cwd: string, failed: ReadonlySet<string>): Readings {
  const sources: ReloadedSource[] = [];
  const totals = emptyCounts();

  for (const source of app.sources.list()) {
    let listed: Candidates;
    try {
      listed = source.candidates({ cwd, model: COUNTING_DECLARATION });
    } catch (cause) {
      app.log.warn(
        `Source "${source.id}" failed to report its candidates for "${cwd}": ${describe(cause)}; skipped`,
      );
      sources.push({ id: source.id, counts: emptyCounts(), failed: true });
      continue;
    }

    const counts: Record<Dimension, number> = emptyCounts();
    for (const candidate of listed) counts[candidate.dimension] += 1;
    for (const dimension of DIMENSIONS) totals[dimension] += counts[dimension];

    sources.push({ id: source.id, counts, failed: failed.has(source.id) });
  }

  return { sources, counts: totals };
}

/** 四维各 0：`Readings` 与 `ReloadCounts` 的形状就是这一张表，缺一维就少一个读数 */
function emptyCounts(): Record<Dimension, number> {
  const counts = {} as Record<Dimension, number>;
  for (const dimension of DIMENSIONS) counts[dimension] = 0;
  return counts;
}

/**
 * 一份「读成了」与一句原因。读不出来时**不动**上一份（两份文件的 `reload` / `load` 都是整份替换或
 * 原样留着：`Config.reload` 解析失败时上一份原样在、`Definitions.load` 到 `readdir` 才抛），
 * 所以这个项目此后仍按旧的那一份跑 —— 回执把这两件事都说出来。
 */
async function rereadStage(
  stage: ReloadStage,
  run: () => Promise<void>,
  errors: { stage: ReloadStage; reason: string }[],
  log: Log,
): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (cause) {
    const reason = describe(cause);
    log.warn(
      `Reloading "${stage}" failed: ${reason}; this project keeps running on the previous one`,
    );
    errors.push({ stage, reason });
    return false;
  }
}

/**
 * 内容那一笔账：把这一份值压成一个可以逐字比对的字符串。
 *
 * 不排键名：配置与定义都是从 `JSON.parse` 读进来的（`Config.reload` / `Definitions.load`），
 * 键序就是文件里的键序，所以同一份字节一定给出同一个字符串；改一个字就变，而顺序变了也算变 ——
 * 那确实是文件被重写过。
 */
function snapshot(value: unknown): string {
  return JSON.stringify(value) ?? "null";
}

/** 「变了什么」：四维的读数与两份内容，一句一条（没变的那些一句都不提） */
function describeChanges(
  before: ReloadCounts,
  after: ReloadCounts,
  contents: { readonly config: boolean; readonly definitions: { readonly changed: boolean } },
): string[] {
  const changes: string[] = [];
  for (const dimension of DIMENSIONS) {
    if (after[dimension] !== before[dimension]) {
      changes.push(`${dimension} ${before[dimension]} → ${after[dimension]}`);
    }
  }
  if (contents.config) changes.push("config changed");
  if (contents.definitions.changed) changes.push("definitions changed");
  return changes;
}
