/**
 * 装配：一次唤醒现算的一个值 —— 哪些工具装上、四维放行了哪些名字、以及每个没装上的为什么没装上。
 *
 * 改动这个文件要守的顺序：**候选 → 可用性 → 权限 → 形态 → 实例化**。
 * 每个候选只出**一条**拒因，先撞上的那一道说它为什么不在，所以两条判据同时成立时只报前一条。
 * 权限那一道**按维**判（`verdictOf`）：一个名字只在它自己那一维里判，其余三维写的是什么与它无关。
 * 「同一个名字被另一个来源接管」不是拒因（它不属于任何一道筛），只在 stderr 留一行。
 * `allowed` 与 `tools` 同一趟算出：不缓存、不持有、不跨会话共用。
 * 这里会出什么错：`allowed` 由另一次计算给出，放行了却没人装上 —— 「目录里明明有这个技能，
 * 为什么模型看不见」这个问题就答不出来了。
 */
import type { ModelDeclaration, Tool } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import {
  type Dimension,
  type PermissionNames,
  type Permissions,
  permissionsIn,
  verdictOf,
} from "../definition/Permissions.js";
import { ASYNC_EXEC_TOOL, ASYNC_TIMEOUT_TOOL } from "../plugins/async-tasks/names.js";
import {
  CREATE_SESSION_TOOL,
  POST_MESSAGE_TOOL,
  READ_SESSION_STATUS_TOOL,
  WAKE_SESSION_TOOL,
} from "../session/peers/names.js";
import { describe } from "../app/document.js";
import type { Candidate, Source } from "./Sources.js";

/**
 * 装配路径的形态：谁在用它。`child` 是由另一段会话开出来的会话（看会话行的血缘）。
 * 这一笔只实现 `human` 与 `one-shot` 两支的名单，`child` / `subagent` 的形状在这儿，名单随后补。
 */
export type AssemblyShape = "human" | "child" | "one-shot" | "subagent";

/**
 * 一个候选为什么没被装上。四种来路各自能回答一句不同的话，客户端据此说四句不同的解释。
 * `excluded` 的 `by` 与形态名不同：`child` 那一支在线上叫 `child-session`（说的是「别人开的会话」）。
 */
export type Rejection =
  | { readonly name: string; readonly why: "missing-domain"; readonly domain: string }
  | { readonly name: string; readonly why: "model-input"; readonly needs: "image" | "file" }
  | {
      readonly name: string;
      readonly why: "not-allowed" | "denied";
      readonly dimension: Dimension;
    }
  | {
      readonly name: string;
      readonly why: "excluded";
      readonly by: "one-shot" | "subagent" | "child-session";
    };

/**
 * 装配结果里「放行了哪些名字」那一格：四维各一组。
 *
 * 形状取**旧版线上那一份**（`{ allow: { 四维 } }`）而不是定义上那种「四维各一格」：装完之后只剩
 * 「放行了谁」，四维各自的方向在结果里已经没有信息（没放行的名字全都进了 `report`），而读它的一方
 * 按旧版写 —— `scripts/core-tools.mjs:724-726` 读的是 `assembled.allowed.allow.tools`。
 * 两个都是这同一趟算出来的，见 `assemble` 末尾那一处。
 */
export interface AllowedNames {
  readonly allow: PermissionNames;
}

/** 装配的结果：装上哪几把、放行了哪几个名字、没装上的各自为什么 */
export interface Assembly {
  readonly tools: readonly Tool[];
  readonly allowed: AllowedNames;
  readonly report: readonly Rejection[];
}

/** 一次装配要什么：模型的事实、定义上那四格权限（四维各一格）、走的是哪条路 */
export interface AssemblyRequest {
  readonly model: ModelDeclaration;
  readonly permissions: Permissions;
  readonly shape: AssemblyShape;
}

export type AssemblyDeps = Pick<App, "sources" | "has" | "log">;

/**
 * 形态不该有的那几把。名单是事实，不是策略：一次性 Agent 的寿命在调用栈里，与别的会话说话、
 * 起一个回来再收结果的后台任务，在它手上只有必错的路。
 *
 * `subagent` 那一支与 `one-shot` 同一份名单：被派出去的子代理也是一个一次性执行体。它自己那把
 * 工具由造它的那一处摘（名字取决于定义，不在这一张静态表里），见 `subagents/SubAgentTool.ts`。
 *
 * `child` 那一支只摘一把：`create_session`。由别的会话开出来的会话不能再开一层 ——「只限一层」
 * 这条产品限制就落在这一行上，工具里一个字也不判（模型手上没有那把工具就不会去试）。
 * 投递与观测两把照旧保留：同级的会话之间可以双向通信，投递本身不看关系。
 */
const ONE_SHOT_EXCLUDED = [
  CREATE_SESSION_TOOL,
  READ_SESSION_STATUS_TOOL,
  WAKE_SESSION_TOOL,
  POST_MESSAGE_TOOL,
  // 后台任务那两把（`plugins/async-tasks`）：它们的结果在将来某个时刻才回来，那时一次性执行体的
  // 调用栈已经退了，没有收件人。名字从那一颗插件借（`names.ts`）：摘除与登记共用一个字面量，
  // 改一处不会在另一处静默失效
  ASYNC_EXEC_TOOL,
  ASYNC_TIMEOUT_TOOL,
] as const;

const EXCLUDED: Readonly<Record<AssemblyShape, readonly string[]>> = {
  human: [],
  // 名字从 `session/peers/names.ts` 那一处 import：摘除与登记共用一个字面量，改一处不会在另一处静默失效
  child: [CREATE_SESSION_TOOL],
  "one-shot": ONE_SHOT_EXCLUDED,
  subagent: ONE_SHOT_EXCLUDED,
};

/** 形态在拒因里的那个名字；`human` 那一支一个名字都不摘，走不到这儿 */
function shapeOfBy(
  shape: Exclude<AssemblyShape, "human">,
): "one-shot" | "subagent" | "child-session" {
  return shape === "child" ? "child-session" : shape;
}

/**
 * 装一遍。`cwd` 由调用方给（项目行的那一格），来源在根上按注册顺序排开。
 * 这里会出什么错：把 `instantiate` 挪到筛之前，被禁掉的候选也被造一遍，那一次连接与读盘就白花了。
 */
export function assemble(app: AssemblyDeps, request: AssemblyRequest & { cwd: string }): Assembly {
  // 定义那一份已经由 `Definitions` 的 `permissionsOf` 折过一道；这里再折一道是为了**直接调装配**的
  // 调用方（自验脚本把文档形状的那一份原样交进来，它们不走读盘那一步）。折法是同一处代码
  // （`definition/Permissions.ts` 的 `permissionsIn`），两条路不会读出两个答案。
  const permissions = permissionsIn(
    request.permissions,
    `the assembly request of "${request.cwd}"`,
    app.log,
  );
  const sources = app.sources.list();
  // 候选只问一次：来源那一侧可能每次问都重新算一遍，问两次就可能在两处给出不同的东西。
  // 一个来源在候选里抛错时只跳过它：坏掉的往往是一个可选的来源（用户工具目录里某个文件的顶层
  // 就抛），而其余来源照常装配 —— 否则这一段会话一把工具都没有，且看不出是谁的问题
  const listed: { source: Source; candidates: readonly Candidate[] }[] = [];
  for (const source of sources) {
    try {
      listed.push({
        source,
        candidates: source.candidates({ cwd: request.cwd, model: request.model }),
      });
    } catch (cause) {
      app.log.warn(
        `Source "${source.id}" failed to report its candidates for "${request.cwd}": ${describe(cause)}; skipped`,
      );
    }
  }

  // 名字最后归谁：后注册者胜，先注册的那一份让出来（同一次注册里后报的也一样）
  const owner = new Map<string, Source>();
  for (const { source, candidates } of listed) {
    for (const candidate of candidates) owner.set(candidate.name, source);
  }

  const report: Rejection[] = [];
  const allowed: Record<Dimension, string[]> = { tools: [], skills: [], subagents: [], mcps: [] };
  const kept: { source: Source; names: string[] }[] = [];

  for (const { source, candidates } of listed) {
    const names: string[] = [];
    for (const candidate of candidates) {
      // 这个名字归别人：它不是被谁拒掉，只是同一个名字由后注册的那一份说了算。留一行痕 —— 名字被顶掉
      // 的那一份在线上没有任何一格能说话（`Rejection` 那五个变体是冻结的契约，加一个变体就破了它），
      // 于是「我自己写的那个 `rm` 怎么不见了」只有这一行能回答
      const winner = owner.get(candidate.name);
      if (winner !== source) {
        app.log.warn(
          `Source "${source.id}": "${candidate.name}" is taken by source "${winner?.id ?? "unknown"}" (later registration wins); dropped`,
        );
        continue;
      }

      const available = availabilityOf(candidate);
      if (available.requires !== undefined && !app.has(available.requires)) {
        report.push({ name: candidate.name, why: "missing-domain", domain: available.requires });
        continue;
      }
      if (
        available.requiresModelInput !== undefined &&
        !request.model.input.includes(available.requiresModelInput)
      ) {
        report.push({
          name: candidate.name,
          why: "model-input",
          needs: available.requiresModelInput,
        });
        continue;
      }

      const verdict = verdictOf(permissions, candidate.dimension, candidate.name);
      if (verdict !== undefined) {
        report.push({ name: candidate.name, why: verdict, dimension: candidate.dimension });
        continue;
      }

      if (request.shape !== "human" && EXCLUDED[request.shape].includes(candidate.name)) {
        report.push({ name: candidate.name, why: "excluded", by: shapeOfBy(request.shape) });
        continue;
      }

      names.push(candidate.name);
      allowed[candidate.dimension].push(candidate.name);
    }
    if (names.length > 0) kept.push({ source, names });
  }

  // `report` 同时写一条日志（`TRD.md` §5.3）：这一行是「目录里明明有这个技能，为什么模型看不见」
  // 事后唯一的出口 —— 另一条是 `host.diagnostics`，它要人在场才问得出来。一条拒因一行；空报告一行
  // 都不写，没有东西被拒的时候写日志只是噪音。写在这里而不是返回之后：来源造工具时抛错，那几条拒因
  // 已经算出来了，不该跟着一起没
  for (const rejection of report) {
    app.log.warn(`Assembly rejected "${rejection.name}": ${reasonOf(rejection)}`);
  }

  // 实例化放在最后：这时候四维放行名单已经定了，来源拿到的是最终那一份。
  // 交给来源的是 `Permissions`（四维各一格：这一维放行了谁），与交出去那一格 `allowed`
  // （`{ allow: 四维 }`，旧版线上的读法）是同一份名单的两种拼法，同一趟算出来，不存第二份。
  const perDimension: Permissions = {
    tools: { allow: allowed.tools },
    skills: { allow: allowed.skills },
    subagents: { allow: allowed.subagents },
    mcps: { allow: allowed.mcps },
  };
  const tools: Tool[] = [];
  for (const { source, names } of kept) {
    tools.push(
      ...source.instantiate({
        cwd: request.cwd,
        model: request.model,
        allowed: perDimension,
        names,
      }),
    );
  }

  return { tools, allowed: { allow: allowed }, report };
}


/**
 * 一条拒因写成日志里那一句话：五种来路各自说清是哪一格说了不许。
 *
 * 与线上那一格（`Rejection`）说的是同一件事，只是给不同的读者看 —— 客户端拿它说四句给用户听的
 * 解释，日志拿它回答「为什么这个技能不在」那一问。`not-allowed` 与 `denied` 分开：前者是名单里
 * 没写、后者是名单里明写了不许，说出是哪一句才找得到该改的那一格。
 */
function reasonOf(rejection: Rejection): string {
  switch (rejection.why) {
    case "missing-domain":
      return `the "${rejection.domain}" domain is not installed`;
    case "model-input":
      return `the model does not take "${rejection.needs}" input`;
    case "not-allowed":
      return `not listed in the "${rejection.dimension}" permission allow list`;
    case "denied":
      return `listed in the "${rejection.dimension}" permission deny list`;
    case "excluded":
      return `never given to a "${rejection.by}" assembly`;
  }
}

/** 一个候选声明的两项可用性：候选上写了就用它的，否则问工具自己 */
function availabilityOf(candidate: Candidate): {
  requires?: string;
  requiresModelInput?: "image" | "file";
} {
  if (typeof candidate.tool === "function") {
    return {
      ...(candidate.requires === undefined ? {} : { requires: candidate.requires }),
      ...(candidate.requiresModelInput === undefined
        ? {}
        : { requiresModelInput: candidate.requiresModelInput }),
    };
  }
  return {
    requires: candidate.requires ?? candidate.tool.requires,
    requiresModelInput: candidate.requiresModelInput ?? candidate.tool.requiresModelInput,
  };
}
