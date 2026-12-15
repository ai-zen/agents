/**
 * `call_skill_sub_agent`：把一件活整件交给一个标了「支持派活」的技能，由它带自己那份上下文跑完、
 * 交回结果 —— 父只收到最后那一条回话，中间那几十次工具调用不进父的历史。
 *
 * 它与 `load_skill` 回答的不是同一件事：那一把把正文装进**这一段**上下文、模型自己干；这一把造一个
 * 一次性执行体，正文在那一个执行体里当系统消息（旧版同一处，
 * `reference/agents/packages/sdk/src/scope/plugins/skills/skillTools.ts:99-210`）。
 *
 * 枚举就是白名单：只有 `subAgent` 那一格为真的技能进得去（同文件 `:108` 只留 `s.subAgent`）。点名
 * 不在名单里的、`SKILL.md` 读不出来的、以及盘上那一格没标支持派活的，各抛一句说得清的话（同文件
 * `:155-159`、`:160-163`、`:164-168`）。抛是对的：`AgentToolLazy` 那一侧只要一个造出来的执行体，而
 * 内核把抛出来的这一句原样写进那条工具结果消息（`packages/core/src/Agent.ts` 的 `runOneTool` 里那个
 * catch），模型读到的就是它。
 *
 * 执行体按 `subagent` 形态装配，与 `subagents/SubAgentTool.ts` 同一套：一次性执行体不该有的那几把
 * 在 `workspace/Assembly.ts` 的 `ONE_SHOT_EXCLUDED` 里，这里一个字都不另抄。权限用**父这一趟放行过
 * 的那一份**（`instantiate` 手里就有）：委派不比父宽松 —— 写死成「全放行」等于绕开权限；也不比父更窄
 * —— 交一份空权限进去，子执行体连 `load_skill` 都没有，那份 `SKILL.md` 里写的「读 references/x.md」
 * 它就做不到了。
 *
 * 这里会出什么错：枚举照全量技能列。那样模型会点名一个没标支持派活的技能，跑到造执行体才被拒，
 * 这一次委派白花，而界面上看起来像那个技能坏了。
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  Agent,
  AgentToolLazy,
  Message,
  type Tool,
  type ToolCallContext,
} from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { assetTransportHooks } from "../../asset/transport.js";
import { objectArg, stringArg } from "../builtin-tools/args.js";
import { DEFAULT_GUARD_LINE } from "../guard/cells.js";
import type { Permissions } from "../../definition/Permissions.js";
import { hardLineOf } from "../guard/hardLine.js";
import { assemble } from "../../workspace/Assembly.js";
import { type SkillInfo, parseFrontmatter } from "./discover.js";

/** 装配那一侧与这里用的是同一个字面量：名字写两处，改一处另一处就静默失效 */
export const CALL_SKILL_SUB_AGENT_TOOL = "call_skill_sub_agent";

/**
 * 入口工具的声明只有一句：它是什么。旧版那一句照搬 —— 模型要先知道「这件事整件交给它」，
 * 而不是「再读一份文档」。
 */
const DESCRIPTION =
  "Delegate a task to the specified Skill SubAgent, which completes it independently and returns " +
  "the result.";

/**
 * 造这一把。三个入参在装配那一刻定死：
 *
 * - `skills`：放行过的那几个技能（装配算出来的 `allowed.skills`），枚举与白名单都从它来；
 * - `permissions`：父这一趟那四维放行名单，委派出去的执行体照它再装一遍；
 * - `app`：装配要的那几格（`sources` / `has`）、中断策略、素材出网。
 */
export function callSkillSubAgentTool(
  app: App,
  skills: readonly SkillInfo[],
  permissions: Permissions,
): Tool {
  const delegable = skills.filter((skill) => skill.subAgent);
  const ids = delegable.map((skill) => skill.id);
  const byId = new Map(delegable.map((skill) => [skill.id, skill]));

  return new AgentToolLazy({
    function: {
      name: CALL_SKILL_SUB_AGENT_TOOL,
      description: DESCRIPTION,
      parameters: {
        type: "object",
        properties: {
          skill_id: {
            type: "string",
            description: skillIdDescription(delegable),
            // 枚举就是放行名单：模型照着一个不在名单里的名字去猜，这条路本来就不该开
            ...(delegable.length === 0 ? {} : { enum: ids }),
          },
          task: {
            type: "string",
            description: "Task description to delegate to the Skill SubAgent",
          },
        },
        required: ["skill_id", "task"],
        additionalProperties: false,
      },
    },
    // 初始消息得等参数到手才知道（`skill_id` 指向哪份 `SKILL.md`），所以不传模板、由下面这一处装。
    // 中断信号与委派边界（`onSubAgentStart` / `onSubAgentEnd`、事件转发、用量累加）都由
    // `AgentToolLazy` 统一处理，这里一个字不碰。
    buildAgent: async (parsedArgs: Record<string, unknown>, ctx: ToolCallContext) => {
      const args = objectArg(parsedArgs);
      if (typeof args === "string") throw new Error(args);
      const skillId = stringArg(args, "skill_id");
      if (skillId === undefined) {
        throw new Error("call_skill_sub_agent 的「skill_id」要一个字符串，收到的不是");
      }
      const task = stringArg(args, "task");
      if (task === undefined) {
        throw new Error("call_skill_sub_agent 的「task」要一个字符串，收到的不是");
      }

      const skill = byId.get(skillId);
      if (skill === undefined) {
        throw new Error(
          `技能「${skillId}」不能当子 Agent 派活；这里能派的技能是：${
            ids.join("、") || "（一个都没有）"
          }`,
        );
      }

      // 调用这一刻现读一遍：发现是装配之前的事，中间那份 `SKILL.md` 可能被改了、被删了。旧版也是
      // 在这一刻读的（`skillTools.ts:160-163` 的 `readSkill`），读不到就交那一句「核实名字」。
      let content: string;
      try {
        content = await readFile(join(skill.dirPath, "SKILL.md"), "utf-8");
      } catch {
        throw new Error(
          `技能「${skillId}」读不出来：它的 SKILL.md 已经不在了或者读不了，核一下那个技能目录`,
        );
      }

      // 支不支持派活看盘上这一刻那一格，不看发现那一刻的结论：两者之间那一格可能被改掉
      // （旧版同一处 `skillTools.ts:164-168`，读到的是 `readSkill` 现解析的 frontmatter）
      if (parseFrontmatter(content).subAgent !== true) {
        throw new Error(
          `技能「${skillId}」不支持子 Agent 模式：用 load_skill 读它的说明，这份活自己做`,
        );
      }

      // 父手上那一份工具照同一份权限、同一形态再装一遍。那一份名单里剔掉的一次性执行体工具
      // （PeerSession 三件与 `async_*`）由 `Assembly` 的 `subagent` 那一支说，这里不另抄
      const parent = ctx.agent;
      const assembly = assemble(app, {
        cwd: ctx.cwd,
        model: parent.model.declaration,
        permissions,
        shape: "subagent",
      });

      // 自己那把要从名单里摘掉：调用链是「父 → 技能 → 它的工具」，不是「技能 → 技能」——
      // 不摘的话一次委派里还能再委派，一层套一层没有尽头（旧版同一处 `skillTools.ts:178-180`）
      const tools = assembly.tools.filter((tool) => tool.name !== CALL_SKILL_SUB_AGENT_TOOL);

      const strategies = app.config.interruptStrategies();
      const child = new Agent({
        // 身份就是目录名：诊断与事件里看得出这一趟是哪个技能在跑
        id: skill.id,
        // 模型与参数跟父级同一份（旧版 `skillTools.ts:183-185`）：委派不换模型，换的是上下文
        model: parent.model,
        params: parent.params,
        messages: [Message.System(content), Message.User(task)],
        tools: [...tools],
        cwd: ctx.cwd,
        // 一次性委派：跑完即终止，不与父会话共用寿命
        lifetime: "one-shot",
        abortedMessageStrategy: strategies.message,
        abortedToolRoundStrategy: strategies.toolRound,
        abortedToolRoundReason: strategies.toolRoundReason,
      });
      // 技能这一格不读定义（它是一条 `SKILL.md`，没有定义行可读），所以取的是防护那一颗给的缺省硬线
      // `DEFAULT_GUARD_LINE` —— 那个数归它（§4.2：缺省写清是谁的缺省，核心不再有一份自己的「出厂值」）。
      // 这一条因此是一个常数，不随哪一份定义变：这一颗委派身上没有可读的定义。
      child.use(hardLineOf(DEFAULT_GUARD_LINE, app.translator.t));
      child.use(assetTransportHooks(app));
      return child;
    },
  });
}

/** 参数那一格的说明：可选哪几个、各自是干什么的（模型靠 `description` 决定派哪一个） */
function skillIdDescription(skills: readonly SkillInfo[]): string {
  const list = skills
    .map(
      (skill) =>
        `  - ${skill.id}: ${skill.description === "" ? "No description" : skill.description}`,
    )
    .join("\n");
  return (
    `Select a Skill that supports SubAgent mode\n\nSkill descriptions:\n` +
    `${list === "" ? "  No Skills available" : list}`
  );
}
