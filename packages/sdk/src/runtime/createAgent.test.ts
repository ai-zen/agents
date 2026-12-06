import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { stubModel } from "../testing.js";
import { AgentNS, Message } from "@ai-zen/agents-core";
import { startFakeLlm } from "@ai-zen/fake-llm";
import { createAgent } from "./createAgent.js";
import { AgentRepository } from "../crud/AgentRepository.js";
import { Scope } from "../scope/Scope.js";
import { allInOne } from "../scope/plugins/allInOne.js";
import { PeerSessionsScopePlugin } from "../scope/plugins/peers/PeerSessionsScopePlugin.js";
import {
  CREATE_SESSION_TOOL,
  PEER_SESSION_TOOL_NAMES,
  POST_MESSAGE_TOOL,
  READ_SESSION_STATUS_TOOL,
} from "../scope/plugins/peers/peerSessionTools.js";
import { ASYNC_TASK_TOOL_NAMES } from "../scope/plugins/builtin/asyncTasks.js";
import type { PeerSessionPort } from "../scope/plugins/peers/peerSessionTools.js";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AgentDefinition, AppConfig } from "../types/index.js";

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), "ai-zen-resolve-"));
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const config: AppConfig = {
  endpoints: [
    { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com", apiKey: "sk-xxx" },
  ],
  models: [
    {
      id: "gpt4",
      name: "GPT-4",
      endpointId: "openai",
      family: "deepseek-chat",
      // 出厂参数：参数解析的用例要能看出「覆盖有没有生效」（以及没覆盖时它还在）
      defaultParams: { temperature: 0.3 },
    },
    // 三级解析要用到第二个模型（会话级覆盖 / 全局兜底各取一个，才能看出谁赢）
    {
      id: "gpt4-mini",
      name: "GPT-4 mini",
      endpointId: "openai",
      family: "deepseek-chat",
      defaultParams: { reasoningLevel: "high" },
    },
  ],
};

async function makeScope(
  opts: {
    subAgentsPaths?: string[];
    skillsPaths?: string[];
    toolsPaths?: string[];
    mcpPaths?: string[];
    /** 覆盖/追加配置（三级解析的用例要看 `defaultModel`） */
    config?: Partial<AppConfig>;
    /**
     * 装不装 PeerSession 插件（装了才有那三个会话级工具）。
     *
     * 它不在 `allInOne` 里：PeerSession 不是磁盘上的定义，是宿主的运行时能力（候选名固定三个，
     * 从端口进来），所以标准插件包里没有它 —— 要测那三个名字就得自己装一个。
     */
    peerSessions?: boolean;
  } = {},
): Promise<Scope> {
  const scope = new Scope({
    getConfig: () => ({ ...config, ...opts.config }),
    agentsDir: join(dir, "agents"),
    cwd: dir,
  }).use(...allInOne(opts));
  if (opts.peerSessions) scope.use(new PeerSessionsScopePlugin(fakePeerSessionPort()));
  await scope.init();
  return scope;
}

/** 假端口：会话级工具的用例只数工具名单，端口方法都不会被调到 */
function fakePeerSessionPort(): PeerSessionPort {
  return {
    async create() {
      return { ok: true, sessionId: "session-1", label: "占位会话" };
    },
    async status() {
      return { found: false, status: null };
    },
    async post() {
      return { ok: true, owned: false };
    },
    async wake() {
      return { found: false };
    },
  };
}

async function writeAgentFile(id: string, def: Partial<AgentDefinition> = {}) {
  const agentsDir = join(dir, "agents");
  await fs.mkdir(agentsDir, { recursive: true });
  const agent: AgentDefinition = {
    id,
    name: id,
    modelId: "gpt4",
    messages: [Message.System("You are helpful.")],
    permissions: {
      tools: { allow: ["*"] },
      skills: { allow: ["*"] },
      mcps: { allow: ["*"] },
      subagents: { allow: ["*"] },
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...def,
    // 阈值是必填的策略字段：`def` 里可能带一个 `undefined`，这里给夹具一个默认
    tokenThresholds: def.tokenThresholds ?? { handoff: 400_000, guard: 800_000 },
  };
  await fs.writeFile(join(agentsDir, `${id}.json`), JSON.stringify(agent, null, 2));
}

async function writeSubAgent(id: string, functionName: string) {
  const subDir = join(dir, "sub-agents");
  await fs.mkdir(subDir, { recursive: true });
  const agent: AgentDefinition = {
    tokenThresholds: { handoff: 400_000, guard: 800_000 },
    id,
    name: id,
    messages: [Message.System("You are a sub-agent."), Message.User("{{task}}")],
    function: {
      name: functionName,
      description: "A sub-agent",
      parameters: { type: "object", properties: {}, required: [] },
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await fs.writeFile(join(subDir, `${id}.json`), JSON.stringify(agent, null, 2));
}

async function writeSkill(id: string, description: string) {
  const skillDir = join(dir, "skills", id);
  await fs.mkdir(skillDir, { recursive: true });
  await fs.writeFile(
    join(skillDir, "SKILL.md"),
    `---\nname: ${id}\ndescription: ${description}\n---\n# ${id}`,
  );
}

async function writeMcpConfig(servers: Record<string, unknown>) {
  await fs.writeFile(join(dir, "mcp.json"), JSON.stringify({ mcpServers: servers }, null, 2));
}

describe("createAgent", () => {
  it("从磁盘完整装配 Agent", async () => {
    await writeAgentFile("my-agent");
    await writeSubAgent("sa1", "sub_agent_default");
    await writeSkill("code-review", "代码审查");
    await writeMcpConfig({ github: { transport: "stdio", command: "gh" } });

    const scope = await makeScope({
      subAgentsPaths: [join(dir, "sub-agents")],
      skillsPaths: [join(dir, "skills")],
      mcpPaths: [join(dir, "mcp.json")],
    });
    const agent = await createAgent(scope, "my-agent");

    // SdkAgent 定义携带 permissions
    expect(agent.definition.permissions).toBeDefined();
    expect(agent.definition.permissions!.tools).toEqual({ allow: ["*"] });

    const names = agent.tools.map((t: any) => t.function.name);
    expect(names).toContain("sub_agent_default");
  });

  it("Agent 不存在时抛异常", async () => {
    const scope = await makeScope();

    await expect(createAgent(scope, "nonexistent")).rejects.toThrow(
      'Agent "nonexistent" not found',
    );
  });

  it("定义文件在但读不出来：报真实原因，不说「找不到这个AgentDefinition」", async () => {
    const agentsDir = join(dir, "agents");
    await fs.mkdir(agentsDir, { recursive: true });
    await fs.writeFile(join(agentsDir, "broken.json"), "{ 这里坏掉了", "utf-8");

    const scope = await makeScope();
    const error = await createAgent(scope, "broken").then(
      () => null,
      (thrown: Error) => thrown,
    );
    if (error === null) throw new Error("坏文件竟然装配成功了");

    // 这是两个答案：「这一条坏了」与「没这一条」，不能对用户说错的那一个
    expect(error.message).toContain('Agent "broken" definition could not be read');
    expect(error.message).not.toContain("not found");
  });

  it("可选的发现目录不存在不抛异常", async () => {
    await writeAgentFile("my-agent");

    const scope = await makeScope();

    const agent = await createAgent(scope, "my-agent");
    expect(agent.tools.length).toBeGreaterThan(0); // 内置工具默认存在
  });

  it("append 不应污染 Agent 定义模板（definition.messages 引用隔离）", async () => {
    await writeAgentFile("my-agent");

    const scope = await makeScope();
    const agent = await createAgent(scope, "my-agent");

    const templateBefore = agent.definition.messages!.map((m) => ({ ...m }));
    const templateCount = templateBefore.length;

    // 会话过程中 append 新消息（模拟一轮对话）
    agent.append(Message.User("你好"));
    agent.append(Message.Assistant("你好！"));

    // 模板未被污染：definition.messages 仍为初始模板
    expect(agent.definition.messages).toHaveLength(templateCount);
    expect(agent.definition.messages).toEqual(templateBefore);
    // 会话消息独立累积
    expect(agent.messages).toHaveLength(templateCount + 2);
    expect(agent.messages).not.toBe(agent.definition.messages);
  });

  it("Agent 未绑定模型（且无全局兜底）时报错，带上 agentId、不隐式回退", async () => {
    const agentsDir = join(dir, "agents");
    await fs.mkdir(agentsDir, { recursive: true });
    const def: AgentDefinition = {
      tokenThresholds: { handoff: 400_000, guard: 800_000 },
      id: "no-model",
      name: "No Model",
      messages: [Message.System("hi")],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await fs.writeFile(join(agentsDir, "no-model.json"), JSON.stringify(def, null, 2));

    const scope = await makeScope();
    // 带上 agentId：同一条错误在服务端日志里必须能指出是哪份定义没绑模型
    await expect(createAgent(scope, "no-model")).rejects.toThrow(/Agent "no-model" has no model/);
  });

  it("会话级覆盖优先：传了 options.modelId 就用它，Agent 定义不被改写", async () => {
    await writeAgentFile("my-agent", { modelId: "gpt4" });
    const scope = await makeScope();

    const agent = await createAgent(scope, "my-agent", { modelId: "gpt4-mini" });

    // 运行期看到的就是覆盖后的模型（状态栏 / 阀值 / 插件都读 definition.modelId）
    expect(agent.definition.modelId).toBe("gpt4-mini");
    // 磁盘上的定义一个字没动：覆盖只属于这一段会话
    const onDisk = await new AgentRepository(join(dir, "agents")).read("my-agent");
    expect(onDisk!.modelId).toBe("gpt4");
  });

  it("没会话级覆盖时用 Agent 定义（全局兜底不该越位）", async () => {
    await writeAgentFile("my-agent", { modelId: "gpt4" });
    const scope = await makeScope({ config: { defaultModel: "gpt4-mini" } });

    const agent = await createAgent(scope, "my-agent");

    expect(agent.definition.modelId).toBe("gpt4");
  });

  it("Agent 定义没绑模型时用 config.defaultModel 兜底", async () => {
    await writeAgentFile("my-agent", { modelId: undefined });
    const scope = await makeScope({ config: { defaultModel: "gpt4-mini" } });

    const agent = await createAgent(scope, "my-agent");

    expect(agent.definition.modelId).toBe("gpt4-mini");
  });

  it("会话级覆盖与全局兜底同时在场时取会话级（三级顺序不许乱）", async () => {
    await writeAgentFile("my-agent", { modelId: undefined });
    const scope = await makeScope({ config: { defaultModel: "gpt4-mini" } });

    const agent = await createAgent(scope, "my-agent", { modelId: "gpt4" });

    expect(agent.definition.modelId).toBe("gpt4");
  });

  /**
   * 参数与模型同源：参数取「模型来自哪一级」那一份。
   *
   * 三条用例对应三档。跨级那一对（会话级模型 + 定义参数）是重点：定义那份参数是配给旧
   * 模型的（这里用 `thinking` 举例子），跟到会话级模型上就是「旧模型参数发给新模型」。
   */
  describe("模型参数跟着档位走", () => {
    it("会话级：取会话级参数，定义那份一个字段都不进来", async () => {
      await writeAgentFile("my-agent", {
        modelId: "gpt4",
        modelParams: { reasoningLevel: "off" },
      });
      const scope = await makeScope();

      const agent = await createAgent(scope, "my-agent", {
        modelId: "gpt4-mini",
        modelParams: { reasoningLevel: "high" },
      });

      // 出厂参数照旧在，覆盖只有会话级那一份
      expect(agent.params).toEqual({
        reasoningLevel: "high",
      });
    });

    it("会话级换模型但没给参数：只用新模型的出厂参数（不退回定义那份）", async () => {
      await writeAgentFile("my-agent", {
        modelId: "gpt4",
        modelParams: { reasoningLevel: "off" },
      });
      const scope = await makeScope();

      const agent = await createAgent(scope, "my-agent", { modelId: "gpt4-mini" });

      expect(agent.params).toEqual({ reasoningLevel: "high" });
    });

    it("定义级：取 Agent 定义参数（三级解析之前的行为，逐字不变）", async () => {
      await writeAgentFile("my-agent", {
        modelId: "gpt4",
        modelParams: { reasoningLevel: "low" },
      });
      const scope = await makeScope();

      const agent = await createAgent(scope, "my-agent");

      expect(agent.params).toEqual({ temperature: 0.3, reasoningLevel: "low" });
    });

    it("全局兜底：没有任何一层的参数，只用模型出厂参数", async () => {
      // 定义没绑模型、却写着参数：那一层参数属于「定义绑定的模型」，不该跟到兜底模型上
      await writeAgentFile("my-agent", {
        modelId: undefined,
        modelParams: { reasoningLevel: "off" },
      });
      const scope = await makeScope({ config: { defaultModel: "gpt4-mini" } });

      const agent = await createAgent(scope, "my-agent", {
        modelParams: { reasoningLevel: "max" },
      });

      expect(agent.params).toEqual({ reasoningLevel: "high" });
    });
  });

  it("Agent 定义缺少 messages 字段时也能正常创建（空值兜底）", async () => {
    await writeAgentFile("my-agent", { messages: undefined });

    const scope = await makeScope();
    const agent = await createAgent(scope, "my-agent");

    expect(agent.messages).toEqual([]);
    agent.append(Message.User("你好"));
    expect(agent.messages).toHaveLength(1);
    // definition.messages 为 undefined 时不应抛错（createAgent 已用 ?? [] 兜底）
    expect(agent.definition.messages).toBeUndefined();
  });

  it("中断策略取自 scope.config；显式参数优先", async () => {
    await writeAgentFile("my-agent");
    const scope = new Scope({
      getConfig: () => ({
        ...config,
        abortedMessageStrategy: "drop",
        abortedToolRoundStrategy: "drop",
      }),
      agentsDir: join(dir, "agents"),
      cwd: dir,
    }).use(...allInOne());
    await scope.init();

    const agent = await createAgent(scope, "my-agent");
    expect(agent.abortedMessageStrategy).toBe("drop");
    expect(agent.abortedToolRoundStrategy).toBe("drop");

    // 显式参数覆盖配置（个别端要临时换策略时不必改文件）
    const overridden = await createAgent(scope, "my-agent", { abortedMessageStrategy: "keep" });
    expect(overridden.abortedMessageStrategy).toBe("keep");
    expect(overridden.abortedToolRoundStrategy).toBe("drop");
  });

  it("scope.config 没写策略时回落 core 默认（消息 drop / 工具轮次 fill）", async () => {
    await writeAgentFile("my-agent");
    const scope = await makeScope();
    const agent = await createAgent(scope, "my-agent");

    expect(agent.abortedMessageStrategy).toBe("drop");
    expect(agent.abortedToolRoundStrategy).toBe("fill");
  });

  /**
   * 寿命是能力差，不是「活多久」的小事：`resident`（缺省）能 `push` 多次，`one-shot` 只能
   * `send` / `runOnce` 一次（宿主的一次性会话、subagent 走的后一条）。缺省不许被默默改掉 ——
   * 常驻是能力更大的那个。
   */
  it("lifetime：缺省造常驻Agent，显式 one-shot 才是一次性", async () => {
    await writeAgentFile("my-agent");
    const scope = await makeScope();

    const resident = await createAgent(scope, "my-agent");
    expect(resident.lifetime).toBe("resident");

    // 显式要一次性：那一格透传到 core 的构造参数（`send` / `runOnce` 的准入判据就是它）
    const once = await createAgent(scope, "my-agent", { lifetime: "one-shot" });
    expect(once.lifetime).toBe("one-shot");
  });

  /**
   * 寿命不只改「能投几次」，还改手上有什么工具：会话级工具跟着「是不是一段会话的 Agent」走，
   * 两个后台工具跟着「将来还有没有人收结果」走。
   *
   * 一次性 Agent 不属于任何一段会话（没有可署名的身份、也开不出有人认领的新会话），那三个工具
   * 在它手上只有必错的路；它也没有能收到后台结果的将来（寿命在调用栈里）。所以造工具时一并排掉
   *（`createAgent.ts` 里那处 exclude，与 `subAgentTools.ts` 给 subagent 的是同一件事的两处）。
   * 常驻的那一侧两样都有：它就是一段会话的 Agent。
   */
  it("一次性Agent拿不到平级会话那三个工具与两个后台工具，常驻的两样都有", async () => {
    await writeAgentFile("my-agent");
    const scope = await makeScope({ peerSessions: true });

    const once = await createAgent(scope, "my-agent", { lifetime: "one-shot" });
    const oneShotNames = once.tools.map((t) => t.function.name);
    for (const name of [...PEER_SESSION_TOOL_NAMES, ...ASYNC_TASK_TOOL_NAMES]) {
      expect(oneShotNames).not.toContain(name);
    }

    const resident = await createAgent(scope, "my-agent");
    const residentNames = resident.tools.map((t) => t.function.name);
    for (const name of [...PEER_SESSION_TOOL_NAMES, ...ASYNC_TASK_TOOL_NAMES]) {
      expect(residentNames).toContain(name);
    }
  });

  /**
   * 别人开出来的那一段会话（`canOpenPeers: false`）：手上少了 `create_session` 一个工具，
   * 投递与问状态那两个照旧在 —— 平级之间是双向说话的，少掉的只是「再开一层」。
   */
  it("canOpenPeers 为 false 时只少了 create_session", async () => {
    await writeAgentFile("my-agent");
    const scope = await makeScope({ peerSessions: true });

    const peer = await createAgent(scope, "my-agent", { canOpenPeers: false });
    const names = peer.tools.map((t) => t.function.name);
    expect(names).not.toContain(CREATE_SESSION_TOOL);
    expect(names).toContain(POST_MESSAGE_TOOL);
    expect(names).toContain(READ_SESSION_STATUS_TOOL);
    // 它是常驻 Agent：两个后台工具的结果有人收，照旧在
    for (const name of ASYNC_TASK_TOOL_NAMES) expect(names).toContain(name);
  });
});

describe("出网标识：createAgent 的 providerSessionId", () => {
  it("给的 ref 出现在端点声明的那个头里；两个 agent 各带各的", async () => {
    const llm = await startFakeLlm({ reply: "ok" });
    try {
      const scope = await makeScope({
        config: {
          endpoints: [
            {
              id: "openai",
              name: "OpenAI",
              baseUrl: llm.baseUrl,
              apiKey: "sk-xxx",
              providerSessionHeader: "x-opencode-session",
            },
          ],
        },
      });
      await writeAgentFile("writer");

      for (const ref of ["sess-1", "sess-2"]) {
        const agent = await createAgent(scope, "writer", {
          lifetime: "one-shot",
          providerSessionId: ref,
        });
        await agent.runOnce("hi");
      }

      expect(llm.requests.map((r) => r.headers["x-opencode-session"])).toEqual([
        "sess-1",
        "sess-2",
      ]);
      await scope.dispose();
    } finally {
      await llm.close();
    }
  });

  it("不给 ref：自己造一个，两个 agent 不相同", async () => {
    const llm = await startFakeLlm({ reply: "ok" });
    try {
      const scope = await makeScope({
        config: {
          endpoints: [
            {
              id: "openai",
              name: "OpenAI",
              baseUrl: llm.baseUrl,
              apiKey: "sk-xxx",
              providerSessionHeader: "x-opencode-session",
            },
          ],
        },
      });
      await writeAgentFile("writer");

      for (let i = 0; i < 2; i += 1) {
        const agent = await createAgent(scope, "writer", { lifetime: "one-shot" });
        await agent.runOnce("hi");
      }

      const seen = llm.requests.map((r) => r.headers["x-opencode-session"]);
      expect(seen[0]).toMatch(/^az-/);
      expect(seen[1]).toMatch(/^az-/);
      expect(seen[0]).not.toBe(seen[1]);
      await scope.dispose();
    } finally {
      await llm.close();
    }
  });
});

describe("出网标识：派出去的 SubAgent 用自己的", () => {
  /**
   * 跑一趟委派，交回三次请求各自带的标识。
   *
   * 三次固定是：父要工具 → 子 Agent 自己答 → 父收尾。
   */
  async function delegateOnce(options: { withOwnModel: boolean }): Promise<unknown[]> {
    const llm = await startFakeLlm({
      reply: [
        {
          tool_calls: [
            {
              id: "call-1",
              type: "function",
              function: { name: "report", arguments: JSON.stringify({ task: "查一下" }) },
            },
          ],
        },
        "子 Agent 答完了",
        "收到",
      ],
    });
    try {
      // 子 Agent 的定义要在 `scope.init()` 之前落盘：发现是在 init 里做的
      await writeSubAgent("helper", "report");
      if (options.withOwnModel) {
        const subFile = join(dir, "sub-agents", "helper.json");
        const subDef = JSON.parse(await fs.readFile(subFile, "utf8")) as AgentDefinition;
        await fs.writeFile(subFile, JSON.stringify({ ...subDef, modelId: "gpt4" }, null, 2));
      }
      await writeAgentFile("writer");

      const scope = await makeScope({
        subAgentsPaths: [join(dir, "sub-agents")],
        config: {
          endpoints: [
            {
              id: "openai",
              name: "OpenAI",
              baseUrl: llm.baseUrl,
              apiKey: "sk-xxx",
              providerSessionHeader: "x-opencode-session",
            },
          ],
        },
      });
      const agent = await createAgent(scope, "writer", {
        lifetime: "one-shot",
        providerSessionId: "sess-p",
      });
      await agent.runOnce("开始");

      const seen = llm.requests.map((r) => r.headers["x-opencode-session"]);
      await scope.dispose();
      return seen;
    } finally {
      await llm.close();
    }
  }

  it("子 Agent 声明了自己的 modelId：用自己的标识", async () => {
    const seen = await delegateOnce({ withOwnModel: true });
    expect(seen).toHaveLength(3);
    expect(seen[0]).toBe("sess-p");
    expect(seen[1]).toMatch(/^az-/);
    expect(seen[1]).not.toBe("sess-p");
    // 回到父 Agent：还是父那一串（上下文没变）
    expect(seen[2]).toBe("sess-p");
  });

  it("子 Agent 跟父用同一个模型：也另建一份 client，标识同样是自己的", async () => {
    const seen = await delegateOnce({ withOwnModel: false });
    expect(seen).toHaveLength(3);
    expect(seen[1]).toMatch(/^az-/);
    expect(seen[1]).not.toBe("sess-p");
    expect(seen[2]).toBe("sess-p");
  });
});
