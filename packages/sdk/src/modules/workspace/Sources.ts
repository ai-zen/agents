/**
 * 能力的来源：一个来源报它这个目录里有哪些候选，装配那一处只把过了三道筛的名字交回来让它造。
 *
 * 分工是三段：`discover` 做异步准备（连服务器、读目录），`candidates` 只报不筛，
 * `instantiate` 只造交回来的那几个名字。三段的顺序不许换 —— 先筛后造，没放行的来源不去连、
 * 不去求值。
 * 这里会出什么错：在 `candidates` 里就把工具造出来，一次装配会把所有来源的全部能力都实例化
 * 一遍，禁掉的那几个也连了一次网络。
 */
import type { ModelDeclaration, Tool } from "@ai-zen/agents-core";

import type { Dimension, Permissions } from "../definition/Permissions.js";
import type { RecordUndo } from "../../app/scope.js";

/**
 * 一个候选：名字、属于哪一维、以及那一把工具（或者造出它的那一步）。
 * 名字是这一份装配里的身份：同一个目录下重名的候选只会有一个活下来。
 */
export interface Candidate {
  readonly name: string;
  readonly dimension: Dimension;
  /** 现成的工具，或者造出它的那一步（技能、MCP 那类要读盘才知道长什么样的） */
  readonly tool: Tool | (() => Tool);
  /**
   * 根上必须有这一格，这个候选才能工作。交回工厂的候选要在候选上写这两项 —— 那时还没有工具
   * 可以问，而「先筛后造」要求筛的时候不造；交回现成工具的不写，从工具身上读。
   */
  readonly requires?: string;
  /** 模型必须能收这类输入。与 `requires` 同一条规则：交给工厂的候选自己写 */
  readonly requiresModelInput?: "image" | "file";
}

/** 一个来源这一趟报上来的候选，按它自己的顺序 */
export type Candidates = readonly Candidate[];

export interface Source {
  /** 同名即重复：两个来源用同一个 id 是写错了，注册那一刻就报 */
  readonly id: string;
  /**
   * 异步准备：连、读目录都在这一步。同一个目录发现一次，第二次不再来（要重来只有下面
   * `forget` 那一格 —— 它只由「有人显式要求重读」的那一处调）。
   */
  discover(cwd: string): Promise<void>;
  /**
   * 忘掉这个目录已经发现过的东西：下一次 `discover(cwd)` 会重新读盘。
   * 只有「有人显式要求重读」（`workspace.reload`）时调它 —— 装配那一侧永远不调，所以
   * 「一个目录只发现一次」这条规矩对常见路径仍然成立。
   * 不实现的来源就是「没有按目录的缓存要清」（MCP 那一处每次 `discover` 都重读五层）。
   */
  forget?(cwd: string): void;
  /** 只报候选，不问权限；形态与可用性也不由它判 */
  candidates(ctx: { cwd: string; model: ModelDeclaration }): Candidates;
  /**
   * 只把过了三道筛的名字造出来。**名字与工具不是一一对应**：有的来源一个名字一把工具，有的来源
   * 把多个名字收进**一把**入口工具（技能就是这样 —— 十个技能也只多一把 `load_skill`，模型看见的是
   * 那把工具，名字只用来判权）。造出来的每一把工具，它的名字都要是 `allowed` 里放行过的那一个。
   * 这里会出什么错：放行的名字没有对应的工具可点 —— `allowed` 里写着放行而模型手上没有那把工具，
   * 「为什么看不见」那一条就没有任何一处能回答。
   */
  instantiate(ctx: {
    cwd: string;
    model: ModelDeclaration;
    /** 求交之后四维放行名单；来源拿它决定要不要做那些贵一点的准备 */
    allowed: Permissions;
    /** 只属于这个来源、且过了三道筛的名字 */
    names: readonly string[];
  }): readonly Tool[];
}

/**
 * 根上的来源登记表：按注册顺序，不排序。
 * 去重方向写死在契约里：**后注册者胜** —— 两个来源报同一个名字时，先注册的那一份让出来。
 * 这里会出什么错：反过来（先注册者胜），后来装上的插件永远被先装上的同名候选挡住，
 * 而界面上看不出是谁在挡。
 */
export class Sources {
  private readonly registered: Source[] = [];

  /** `record` 是安装作用域那一格（`app/scope.ts`）：这一条来源要能只撤它自己 */
  constructor(private readonly record?: RecordUndo) {}

  register(source: Source): void {
    if (this.registered.some((known) => known.id === source.id)) {
      throw new Error(`来源重名：${source.id}`);
    }
    this.registered.push(source);
    // 按身份找那一条：两个来源同 id 进不来（上一句已经拦了），所以这里只可能是它的位置变了
    this.record?.(() => {
      const at = this.registered.lastIndexOf(source);
      if (at >= 0) this.registered.splice(at, 1);
    });
  }

  /** 注册顺序就是装配顺序，不排序 */
  list(): readonly Source[] {
    return this.registered;
  }
}
