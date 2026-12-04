import { beforeEach, describe, it, expect, vi } from "vitest";
import { stubModel } from "../../../testing.js";
import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { createLoadMcpTool, createCallMcpTool, createReadMcpResourceTool } from "./mcpTools.js";
import type { McpConnectionManager } from "./McpConnectionManager.js";
import type { AppConfig, McpServerDefinition, ToolEnv, UploadFn } from "../../../types/index.js";
import { cleanupDumpDir } from "../../../test-support/tool-output.js";

/**
 * Files API 上传走依赖注入（`ToolEnv.deps.upload`）：不 mock "openai" 模块，
 * 既不会真的发网络请求，也不受 `isolate: false` 下模块缓存共享的影响。
 */
const mockUpload = vi.fn<UploadFn>();

/** 带 Files API 能力的端点 + 视觉模型（用于验证上传路径） */
function filesApiConfig(): Partial<AppConfig> {
  return {
    endpoints: [
      {
        id: "deepseek",
        name: "DeepSeek",
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: "sk-test",
        capabilities: { filesApi: true },
      },
    ],
    models: [
      {
        id: "ds-vision",
        name: "DS Vision",
        endpointId: "deepseek",
        family: "deepseek-chat",
        modelName: "ds-vision",
        tokenThresholds: { handoff: 1000, guard: 1500 },
        vision: true,
      },
    ] as AppConfig["models"],
  };
}

/** 纯文本模型配置（未声明 vision）：用于验证媒体退化 */
function textOnlyConfig(): Partial<AppConfig> {
  return {
    endpoints: [
      {
        id: "deepseek",
        name: "DeepSeek",
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: "sk-test",
        capabilities: { filesApi: true },
      },
    ],
    models: [
      {
        id: "ds-chat",
        name: "DS Chat",
        endpointId: "deepseek",
        family: "deepseek-chat",
        modelName: "ds-chat",
        tokenThresholds: { handoff: 1000, guard: 1500 },
      },
    ] as AppConfig["models"],
  };
}

beforeEach(() => {
  mockUpload.mockReset();
  mockUpload.mockResolvedValue("file-mcp-1");
});

/** 构造测试用 ToolEnv（config 可按需覆盖，如 maxToolOutput；出网依赖已注入） */
function makeEnv(config: Partial<AppConfig> = {}): ToolEnv {
  return { cwd: "/tmp", config: config as AppConfig, deps: { upload: mockUpload } };
}

/**
 * 工具运行上下文：模型名来自 `ctx.agent.model`（= ModelDefinition.modelName ?? id）。
 *
 * 端点只能按当前模型反查（`file_id` 是端点维度资源，且不拿 `config.defaultModel` 兜底），
 * 所以测试也必须把 ctx 传进去。
 */
const visionCtx = { agent: { model: stubModel({ id: "ds-vision" }) } } as any;
const chatCtx = { agent: { model: stubModel({ id: "ds-chat" }) } } as any;

/** 测试默认放开全部 server；白名单校验本身另有用例覆盖 */
const ALL_MCP_IDS = (): string[] => mcps.map((m) => m.id);

/** 测试视角的工具：callback 一定存在（`CallbackTool.callback` 在类型上是可选的），ctx 可省略 */
type TestTool = {
  function: any;
  callback: (args: any, ctx?: any) => Promise<any>;
};

const asTestTool = (tool: unknown): TestTool => tool as TestTool;

const loadMcpTool = (manager: McpConnectionManager, servers = mcps): TestTool =>
  asTestTool(createLoadMcpTool(manager, servers));

const callMcpTool = (manager: McpConnectionManager, env: ToolEnv = makeEnv()): TestTool =>
  asTestTool(createCallMcpTool(manager, env, ALL_MCP_IDS()));

const readResourceTool = (manager: McpConnectionManager, env: ToolEnv = makeEnv()): TestTool =>
  asTestTool(createReadMcpResourceTool(manager, env, ALL_MCP_IDS()));

function mockManager(overrides?: Record<string, any>): McpConnectionManager {
  const manager: Record<string, any> = {
    connect: vi.fn(),
    disconnect: vi.fn(),
    disconnectAll: vi.fn(),
    getState: vi.fn(),
    getManifest: vi.fn(),
    getClient: vi.fn(),
    touch: vi.fn(),
    ...overrides,
  };
  // 任务会话的默认形态：当场给结果，且真的去调那个 mock 的 `callTool` ——
  // 这样「传了什么参数、有没有透传 signal」那些断言照旧落在 client 那一层。
  manager.getTaskBridge ??= (name: string) => ({
    call: async (input: { tool: string; args: Record<string, unknown>; signal?: AbortSignal }) => ({
      kind: "immediate" as const,
      outcome: {
        status: "completed" as const,
        result: await manager
          .getClient(name)
          ?.callTool({ name: input.tool, arguments: input.args }, { signal: input.signal }),
      },
    }),
    getResult: vi.fn(),
    cancel: vi.fn(),
  });
  return manager as unknown as McpConnectionManager;
}

const mcps: McpServerDefinition[] = [
  {
    id: "github",
    description: "GitHub file and repository tools",
    transport: "stdio",
    command: "gh",
  },
  {
    id: "slack",
    description: "Slack messaging tools",
    transport: "http",
    url: "https://slack.example.com",
  },
];

describe("createLoadMcpTool", () => {
  it("工具名称和参数正确", () => {
    const manager = mockManager();
    const tool = loadMcpTool(manager);
    expect(tool.function.name).toBe("load_mcp");
    expect((tool.function.parameters.properties as any).server.enum).toEqual(["github", "slack"]);
    expect(tool.function.parameters.required).toContain("server");
    // 披露开关：默认 true；严格模式下「可选」写作「必填但可为 null」
    expect((tool.function.parameters.properties as any).include_manifest.type).toEqual([
      "boolean",
      "null",
    ]);
    expect((tool.function.parameters.properties as any).include_manifest.default).toBe(true);
    expect(tool.function.parameters.required).toContain("include_manifest");
    // description 透传进参数描述，供 LLM 参考（对齐 load_skill）
    const serverDesc = (tool.function.parameters.properties as any).server.description as string;
    expect(serverDesc).toContain("github: GitHub file and repository tools");
    expect(serverDesc).toContain("slack: Slack messaging tools");
    expect(serverDesc).toContain("Available MCP servers");
  });

  it("服务器不存在时返回错误", async () => {
    const manager = mockManager();
    const tool = loadMcpTool(manager);
    const result = await tool.callback({ server: "non-existent" });
    expect(result).toContain("is not configured");
  });

  it("已连接时直接返回 JSON 清单（不含 prompts）", async () => {
    const manifest = {
      tools: [
        { name: "echo", description: "Echo", inputSchema: { type: "object", properties: {} } },
      ],
      resources: [{ uri: "file:///data", name: "Data file", description: "Data file" }],
      prompts: [{ name: "greet", description: "Greeting" }],
    };
    const manager = mockManager({
      getState: vi.fn(() => "connected" as const),
      getManifest: vi.fn(() => manifest),
    });
    const tool = loadMcpTool(manager);
    const result = await tool.callback({ server: "github" });
    const parsed = JSON.parse(result);
    expect(parsed.tools).toEqual(manifest.tools);
    expect(parsed.resources).toEqual(manifest.resources);
    expect(parsed).not.toHaveProperty("prompts");
    expect(manager.connect).not.toHaveBeenCalled();
  });

  it("未连接时调用 connect 并返回 JSON（不含 prompts）", async () => {
    const manifest = {
      tools: [
        {
          name: "list",
          description: "List files",
          inputSchema: { type: "object", properties: {} },
        },
      ],
      resources: [],
    };
    const manager = mockManager({
      getState: vi.fn(() => "disconnected" as const),
      getManifest: vi.fn(() => undefined),
      connect: vi.fn().mockResolvedValue(manifest),
    });
    const tool = loadMcpTool(manager);
    const result = await tool.callback({ server: "github" });
    const parsed = JSON.parse(result);
    expect(parsed.tools).toEqual(manifest.tools);
    expect(parsed.resources).toEqual(manifest.resources);
    expect(parsed).not.toHaveProperty("prompts");
    expect(manager.connect).toHaveBeenCalledWith("github", mcps[0]);
  });

  it("连接失败时返回错误", async () => {
    const manager = mockManager({
      getState: vi.fn(() => "disconnected" as const),
      getManifest: vi.fn(() => undefined),
      connect: vi.fn().mockRejectedValue(new Error("Connection timed out")),
    });
    const tool = loadMcpTool(manager);
    const result = await tool.callback({ server: "github" });
    expect(result).toContain("Failed to connect");
    expect(result).toContain("Connection timed out");
  });

  it("include_manifest=false 且未连接时仅建连并返回摘要（不含工具定义）", async () => {
    const manifest = {
      tools: [
        { name: "echo", description: "Echo", inputSchema: { type: "object", properties: {} } },
        { name: "sum", description: "Sum", inputSchema: { type: "object", properties: {} } },
      ],
      resources: [{ uri: "file:///data", name: "Data file" }],
    };
    const manager = mockManager({
      getState: vi.fn(() => "disconnected" as const),
      getManifest: vi.fn(() => undefined),
      connect: vi.fn().mockResolvedValue(manifest),
    });
    const tool = loadMcpTool(manager);
    const result = await tool.callback({ server: "github", include_manifest: false });

    expect(manager.connect).toHaveBeenCalledWith("github", mcps[0]);
    expect(JSON.parse(result)).toEqual({
      server: "github",
      connected: true,
      tools: 2,
      resources: 1,
      skills: 0,
    });
    // 摘要不得携带任何工具/资源定义（否则节省 token 的目的落空）
    expect(result).not.toContain("inputSchema");
    expect(result).not.toContain("echo");
    expect(result).not.toContain("file:///data");
  });

  it("include_manifest=false 且已连接时返回摘要，不重复建连", async () => {
    const manifest = {
      tools: [
        { name: "echo", description: "Echo", inputSchema: { type: "object", properties: {} } },
      ],
      resources: [],
    };
    const manager = mockManager({
      getState: vi.fn(() => "connected" as const),
      getManifest: vi.fn(() => manifest),
    });
    const tool = loadMcpTool(manager);
    const result = await tool.callback({ server: "github", include_manifest: false });

    expect(manager.connect).not.toHaveBeenCalled();
    expect(manager.touch).toHaveBeenCalledWith("github");
    expect(JSON.parse(result)).toEqual({
      server: "github",
      connected: true,
      tools: 1,
      resources: 0,
      skills: 0,
    });
  });

  it("显式 include_manifest=true 时返回完整清单（同默认）", async () => {
    const manifest = {
      tools: [
        { name: "echo", description: "Echo", inputSchema: { type: "object", properties: {} } },
      ],
      resources: [{ uri: "file:///data", name: "Data file" }],
    };
    const manager = mockManager({
      getState: vi.fn(() => "disconnected" as const),
      getManifest: vi.fn(() => undefined),
      connect: vi.fn().mockResolvedValue(manifest),
    });
    const tool = loadMcpTool(manager);
    const result = await tool.callback({ server: "github", include_manifest: true });
    const parsed = JSON.parse(result);

    expect(parsed.tools).toEqual(manifest.tools);
    expect(parsed.resources).toEqual(manifest.resources);
    expect(result).toContain("inputSchema");
  });

  it("include_manifest=false 但连接失败时仍返回错误（不返回摘要）", async () => {
    const manager = mockManager({
      getState: vi.fn(() => "disconnected" as const),
      getManifest: vi.fn(() => undefined),
      connect: vi.fn().mockRejectedValue(new Error("Connection timed out")),
    });
    const tool = loadMcpTool(manager);
    const result = await tool.callback({ server: "github", include_manifest: false });

    expect(result).toContain("Failed to connect");
    expect(result).toContain("Connection timed out");
    expect(result).not.toContain("connected");
  });
});

describe("createCallMcpTool", () => {
  it("工具名称和参数正确", () => {
    const manager = mockManager();
    const tool = callMcpTool(manager, makeEnv());
    expect(tool.function.name).toBe("call_mcp_tool");
    expect(tool.function.parameters.required).toContain("server");
    expect(tool.function.parameters.required).toContain("tool");
    expect(tool.function.parameters.required).toContain("arguments");
    // 严格模式里没有「任意键的对象」：参数入口是一串 JSON 文本
    expect((tool.function.parameters.properties as any).arguments.type).toBe("string");
  });

  it("arguments 传 JSON 文本：解开之后交给服务器", async () => {
    const mockClient = {
      callTool: vi.fn().mockResolvedValue({ content: [{ type: "text", text: "ok" }] }),
    };
    const manager = mockManager({
      getState: vi.fn(() => "connected" as const),
      getClient: vi.fn(() => mockClient),
    });
    const tool = callMcpTool(manager, makeEnv());
    await tool.callback({ server: "github", tool: "echo", arguments: '{"message":"hello"}' });
    expect(mockClient.callTool).toHaveBeenCalledWith(
      { name: "echo", arguments: { message: "hello" } },
      { signal: undefined },
    );
  });

  it("arguments 不是合法 JSON：把原因交回给模型，不调服务器", async () => {
    const mockClient = { callTool: vi.fn() };
    const manager = mockManager({
      getState: vi.fn(() => "connected" as const),
      getClient: vi.fn(() => mockClient),
    });
    const tool = callMcpTool(manager, makeEnv());
    const result = (await tool.callback({
      server: "github",
      tool: "echo",
      arguments: "{message: hello}",
    })) as string;
    expect(result).toContain("not valid JSON");
    expect(result).toContain("JSON object string");
    expect(mockClient.callTool).not.toHaveBeenCalled();
  });

  it("arguments 是空串或 {}，两者都当没有参数", async () => {
    const mockClient = {
      callTool: vi.fn().mockResolvedValue({ content: [{ type: "text", text: "ok" }] }),
    };
    const manager = mockManager({
      getState: vi.fn(() => "connected" as const),
      getClient: vi.fn(() => mockClient),
    });
    const tool = callMcpTool(manager, makeEnv());
    await tool.callback({ server: "github", tool: "echo", arguments: "" });
    await tool.callback({ server: "github", tool: "echo", arguments: "{}" });
    for (const call of mockClient.callTool.mock.calls) {
      expect(call[0].arguments).toEqual({});
    }
  });

  it("服务器未连接时提示先 load_mcp", async () => {
    const manager = mockManager({
      getState: vi.fn(() => "disconnected" as const),
    });
    const tool = callMcpTool(manager, makeEnv());
    const result = await tool.callback({ server: "github", tool: "echo", arguments: {} });
    expect(result).toContain("Call load_mcp to connect");
  });

  it("客户端不可用时返回错误", async () => {
    const manager = mockManager({
      getState: vi.fn(() => "connected" as const),
      getClient: vi.fn(() => null),
    });
    const tool = callMcpTool(manager, makeEnv());
    const result = await tool.callback({ server: "github", tool: "echo", arguments: {} });
    expect(result).toContain("is not available");
  });

  it("成功调用工具返回结果", async () => {
    const mockClient = {
      callTool: vi.fn().mockResolvedValue({
        content: [{ type: "text", text: "hello world" }],
      }),
    };
    const manager = mockManager({
      getState: vi.fn(() => "connected" as const),
      getClient: vi.fn(() => mockClient),
    });
    const tool = callMcpTool(manager, makeEnv());
    const result = await tool.callback({
      server: "github",
      tool: "echo",
      arguments: { message: "hello" },
    });
    expect(result).toBe("hello world");
    expect(mockClient.callTool).toHaveBeenCalledWith(
      {
        name: "echo",
        arguments: { message: "hello" },
      },
      { signal: undefined },
    );
  });

  it("isError 时返回错误信息", async () => {
    const mockClient = {
      callTool: vi.fn().mockResolvedValue({
        isError: true,
        content: [{ type: "text", text: "Permission denied" }],
      }),
    };
    const manager = mockManager({
      getState: vi.fn(() => "connected" as const),
      getClient: vi.fn(() => mockClient),
    });
    const tool = callMcpTool(manager, makeEnv());
    const result = await tool.callback({ server: "github", tool: "write", arguments: {} });
    expect(result).toContain("Tool execution failed");
    expect(result).toContain("Permission denied");
  });

  it("调用时返回非 text 内容", async () => {
    const mockClient = {
      callTool: vi.fn().mockResolvedValue({
        content: [{ type: "image", data: "base64..." }],
      }),
    };
    const manager = mockManager({
      getState: vi.fn(() => "connected" as const),
      getClient: vi.fn(() => mockClient),
    });
    const tool = callMcpTool(manager, makeEnv());
    const result = await tool.callback({ server: "github", tool: "draw", arguments: {} });
    // 图片不丢弃：转 image_url 内容块返回；无 mimeType 时缺省 image/png
    expect(Array.isArray(result)).toBe(true);
    expect(result).toEqual([
      { type: "image_url", image_url: { url: "data:image/png;base64,base64..." } },
    ]);
  });

  it("调用失败时返回错误信息", async () => {
    const mockClient = {
      callTool: vi.fn().mockRejectedValue(new Error("Network error")),
    };
    const manager = mockManager({
      getState: vi.fn(() => "connected" as const),
      getClient: vi.fn(() => mockClient),
    });
    const tool = callMcpTool(manager, makeEnv());
    const result = await tool.callback({ server: "github", tool: "echo", arguments: {} });
    expect(result).toContain("Failed to call");
    expect(result).toContain("Network error");
  });

  describe("内容块映射", () => {
    /** 造一个返回指定 content 数组的 client */
    function managerWithContent(content: unknown[], extra: Record<string, unknown> = {}) {
      const mockClient = { callTool: vi.fn().mockResolvedValue({ content, ...extra }) };
      return mockManager({
        getState: vi.fn(() => "connected" as const),
        getClient: vi.fn(() => mockClient),
      });
    }

    it("文本与图片混排：首块为文本，图片块原样透传", async () => {
      const tool = callMcpTool(
        managerWithContent([
          { type: "text", text: "Screenshot below" },
          { type: "image", data: "BBBB", mimeType: "image/jpeg" },
        ]),
        makeEnv(),
      );
      const result = await tool.callback({ server: "github", tool: "shot", arguments: {} });
      expect(result).toEqual([
        { type: "text", text: "Screenshot below" },
        { type: "image_url", image_url: { url: "data:image/jpeg;base64,BBBB" } },
      ]);
    });

    it("音频转 file 块（file_data 内联 data URL）", async () => {
      const tool = callMcpTool(
        managerWithContent([{ type: "audio", data: "DDDD", mimeType: "audio/mpeg" }]),
        makeEnv(),
      );
      const result = await tool.callback({ server: "github", tool: "speak", arguments: {} });
      expect(result).toEqual([
        {
          type: "file",
          file_data: "data:audio/mpeg;base64,DDDD",
          filename: expect.stringMatching(/^mcp-media-\d+\.mp3$/),
        },
      ]);
    });

    it("resource.text 并入正文（纯文本时仍返回字符串）", async () => {
      const tool = callMcpTool(
        managerWithContent([
          { type: "text", text: "Prefix" },
          {
            type: "resource",
            resource: { uri: "file:///a.md", mimeType: "text/markdown", text: "# Content" },
          },
        ]),
        makeEnv(),
      );
      const result = await tool.callback({ server: "github", tool: "read", arguments: {} });
      expect(result).toBe("Prefix\n# Content");
    });

    it("resource.blob 按 mimeType 分流：图片走 image_url", async () => {
      const tool = callMcpTool(
        managerWithContent([
          {
            type: "resource",
            resource: { uri: "file:///p.png", mimeType: "image/png", blob: "EEEE" },
          },
        ]),
        makeEnv(),
      );
      const result = await tool.callback({ server: "github", tool: "read", arguments: {} });
      expect(result).toEqual([
        { type: "image_url", image_url: { url: "data:image/png;base64,EEEE" } },
      ]);
    });

    it("resource.blob 非图片时走 file 块", async () => {
      const tool = callMcpTool(
        managerWithContent([
          {
            type: "resource",
            resource: { uri: "file:///a.pdf", mimeType: "application/pdf", blob: "FFFF" },
          },
        ]),
        makeEnv(),
      );
      const result = await tool.callback({ server: "github", tool: "read", arguments: {} });
      expect(result).toEqual([
        {
          type: "file",
          file_data: "data:application/pdf;base64,FFFF",
          filename: expect.stringMatching(/^mcp-media-\d+\.pdf$/),
        },
      ]);
    });

    it("端点声明 Files API 能力时，MCP 图片上传为 file 块（不再 base64 内联）", async () => {
      const tool = callMcpTool(
        managerWithContent([{ type: "image", data: "AAAA", mimeType: "image/png" }]),
        makeEnv(filesApiConfig()),
      );
      const result = await tool.callback(
        { server: "github", tool: "shot", arguments: {} },
        visionCtx,
      );
      expect(result).toEqual([{ type: "file", file_id: "file-mcp-1" }]);
      expect(mockUpload).toHaveBeenCalledTimes(1);
    });

    it("同一张图（相同字节）重复调用：每次都真上传（SDK 不记 id）", async () => {
      const manager = managerWithContent([{ type: "image", data: "AAAA", mimeType: "image/png" }]);
      const tool = callMcpTool(manager, makeEnv(filesApiConfig()));
      await tool.callback({ server: "github", tool: "shot", arguments: {} }, visionCtx);
      await tool.callback({ server: "github", tool: "shot", arguments: {} }, visionCtx);
      expect(mockUpload).toHaveBeenCalledTimes(2);
    });

    it("非视觉模型时 MCP 图片退化为文本提示（避免 4xx），且不上传", async () => {
      const tool = callMcpTool(
        managerWithContent([{ type: "image", data: "AAAA", mimeType: "image/png" }]),
        makeEnv(textOnlyConfig()),
      );
      const result = await tool.callback(
        { server: "github", tool: "shot", arguments: {} },
        chatCtx,
      );
      // 唯一的内容块是文本 → 按既有契约退化为字符串
      expect(typeof result).toBe("string");
      expect(result as string).toContain("does not support image input");
      expect(mockUpload).not.toHaveBeenCalled();
    });

    it("上传失败：媒体块换成一条失败说明（不降级内联，也不静默丢）", async () => {
      mockUpload.mockRejectedValueOnce(new Error("boom"));
      const tool = callMcpTool(
        managerWithContent([{ type: "image", data: "AAAA", mimeType: "image/png" }]),
        makeEnv(filesApiConfig()),
      );
      const result = await tool.callback(
        { server: "github", tool: "shot", arguments: {} },
        visionCtx,
      );
      expect(result).toBe("[media] Failed to convert (image/png): boom");
      expect(mockUpload).toHaveBeenCalledTimes(1);
    });

    it("resource_link 转为文本线索", async () => {
      const tool = callMcpTool(
        managerWithContent([
          { type: "resource_link", name: "Report", uri: "file:///r.md", mimeType: "text/markdown" },
        ]),
        makeEnv(),
      );
      const result = await tool.callback({ server: "github", tool: "list", arguments: {} });
      expect(result).toBe("[resource_link] Report · file:///r.md · text/markdown");
    });

    it("未知类型退化为 JSON 文本，不丢弃", async () => {
      const tool = callMcpTool(
        managerWithContent([{ type: "tool_use", name: "x", id: "1", input: {} }]),
        makeEnv(),
      );
      const result = await tool.callback({ server: "github", tool: "t", arguments: {} });
      expect(result).toBe(JSON.stringify({ type: "tool_use", name: "x", id: "1", input: {} }));
    });

    it("文本不在首块时顺序完整保留（图片在前也不拎到前面）", async () => {
      const tool = callMcpTool(
        managerWithContent([
          { type: "image", data: "AAAA", mimeType: "image/png" },
          { type: "text", text: "The image above" },
          { type: "image", data: "BBBB", mimeType: "image/png" },
        ]),
        makeEnv(),
      );
      const result = await tool.callback({ server: "github", tool: "shot", arguments: {} });
      expect(result).toEqual([
        { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
        { type: "text", text: "The image above" },
        { type: "image_url", image_url: { url: "data:image/png;base64,BBBB" } },
      ]);
    });

    it("文本与图片交错时逐块保持原序（不合并、不重排）", async () => {
      const tool = callMcpTool(
        managerWithContent([
          { type: "text", text: "Image 1:" },
          { type: "image", data: "A", mimeType: "image/png" },
          { type: "text", text: "Image 2:" },
          { type: "image", data: "B", mimeType: "image/png" },
          { type: "text", text: "Done" },
        ]),
        makeEnv(),
      );
      const result = (await tool.callback({
        server: "github",
        tool: "shot",
        arguments: {},
      })) as any[];
      expect(result.map((s) => s.type)).toEqual(["text", "image_url", "text", "image_url", "text"]);
      expect(result[0].text).toBe("Image 1:");
      expect(result[2].text).toBe("Image 2:");
      expect(result[4].text).toBe("Done");
    });

    it("文本交叠落盘时，警告占据首个文本块的位置，其余文本块并到它身上", async () => {
      const big = "z".repeat(50_000);
      const tool = callMcpTool(
        managerWithContent([
          { type: "image", data: "HEAD", mimeType: "image/png" },
          { type: "text", text: big },
          { type: "image", data: "TAIL", mimeType: "image/png" },
        ]),
        makeEnv({ maxToolOutput: 1000 }),
      );
      const result = (await tool.callback({
        server: "github",
        tool: "dump",
        arguments: {},
      })) as any[];

      // 仍是 3 块，图片原位不动，警告落在原来的第 2 位
      expect(result).toHaveLength(3);
      expect(result[0].type).toBe("image_url");
      expect(result[1].type).toBe("text");
      expect(result[2].type).toBe("image_url");

      const warned = JSON.parse(result[1].text);
      expect(warned.outputTooLarge).toBe(true);
      expect(warned.chars).toBe(50_000);
      cleanupDumpDir(dirname(warned.files["result.txt"]));
    });

    it("多次文本超限时只保留一个警告块（其余文本已落盘）", async () => {
      const big = "q".repeat(30_000);
      const tool = callMcpTool(
        managerWithContent([
          { type: "text", text: big },
          { type: "image", data: "MID", mimeType: "image/png" },
          { type: "text", text: big },
        ]),
        makeEnv({ maxToolOutput: 1000 }),
      );
      const result = (await tool.callback({
        server: "github",
        tool: "dump",
        arguments: {},
      })) as any[];
      // 两段文本合并为一个警告块，图片夹在中间
      expect(result).toHaveLength(2);
      expect(result[0].type).toBe("text");
      expect(result[1].type).toBe("image_url");

      const warned = JSON.parse(result[0].text);
      expect(warned.chars).toBe(60_000);
      expect(readFileSync(warned.files["result.txt"], "utf-8")).toHaveLength(60_001); // 两段 + 换行
      cleanupDumpDir(dirname(warned.files["result.txt"]));
    });

    it("文本超限时只保护文本，图片仍原样透传", async () => {
      const big = "z".repeat(50_000);
      const tool = callMcpTool(
        managerWithContent([
          { type: "text", text: big },
          { type: "image", data: "GGGG", mimeType: "image/png" },
        ]),
        makeEnv({ maxToolOutput: 1000 }),
      );
      const result = (await tool.callback({
        server: "github",
        tool: "dump",
        arguments: {},
      })) as any[];

      expect(Array.isArray(result)).toBe(true);
      expect(result).toHaveLength(2);

      // 首块：文本已折叠为警告 + 头尾预览
      expect(result[0].type).toBe("text");
      const warned = JSON.parse(result[0].text);
      expect(warned.outputTooLarge).toBe(true);
      expect(warned.chars).toBe(50_000);
      expect(result[0].text.length).toBeLessThan(5_000);

      // 次块：图片不受影响
      expect(result[1]).toEqual({
        type: "image_url",
        image_url: { url: "data:image/png;base64,GGGG" },
      });

      cleanupDumpDir(dirname(warned.files["result.txt"]));
    });
  });

  describe("输出保护", () => {
    /** 造一个返回指定 text 的 client */
    function managerReturning(text: string, extra: Record<string, unknown> = {}) {
      const mockClient = {
        callTool: vi.fn().mockResolvedValue({ content: [{ type: "text", text }], ...extra }),
      };
      return mockManager({
        getState: vi.fn(() => "connected" as const),
        getClient: vi.fn(() => mockClient),
      });
    }

    it("超过 maxToolOutput 时落盘 result.txt 并只返回头尾预览", async () => {
      const big = "x".repeat(50_000);
      const tool = callMcpTool(managerReturning(big), makeEnv({ maxToolOutput: 1000 }));
      const raw = (await tool.callback({
        server: "github",
        tool: "dump",
        arguments: {},
      })) as string;

      const parsed = JSON.parse(raw);
      expect(parsed.outputTooLarge).toBe(true);
      expect(parsed.chars).toBe(50_000);
      expect(parsed.omitted).toBe(48_000);
      expect(parsed.head).toHaveLength(1000);
      expect(parsed.tail).toHaveLength(1000);
      expect(parsed.warning).toContain("1000");
      // 返回体本身不会把百万字符再塞回上下文
      expect(raw.length).toBeLessThan(5_000);

      // 完整内容已落盘
      const file = parsed.files["result.txt"];
      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file, "utf-8")).toHaveLength(50_000);
      cleanupDumpDir(dirname(file));
    });

    it("未超过上限时原样返回，不落盘", async () => {
      const tool = callMcpTool(managerReturning("hello"), makeEnv({ maxToolOutput: 1000 }));
      const result = await tool.callback({ server: "github", tool: "echo", arguments: {} });
      expect(result).toBe("hello");
    });

    it("缺省 maxToolOutput 时以 DEFAULT_MAX_TOOL_OUTPUT 为上限（32768）", async () => {
      const atLimit = "y".repeat(32_768);
      const tool = callMcpTool(managerReturning(atLimit), makeEnv());
      const result = (await tool.callback({
        server: "github",
        tool: "dump",
        arguments: {},
      })) as string;
      // 正好等于上限不触发保护
      expect(result).toBe(atLimit);
    });

    it("超限且 isError 时警告体保留 isError 标记", async () => {
      const big = "e".repeat(50_000);
      const tool = callMcpTool(
        managerReturning(big, { isError: true }),
        makeEnv({ maxToolOutput: 1000 }),
      );
      const parsed = JSON.parse(
        (await tool.callback({ server: "github", tool: "fail", arguments: {} })) as string,
      );
      expect(parsed.outputTooLarge).toBe(true);
      expect(parsed.isError).toBe(true);
      cleanupDumpDir(dirname(parsed.files["result.txt"]));
    });
  });
});

describe("createReadMcpResourceTool", () => {
  it("工具名称和参数正确", () => {
    const manager = mockManager();
    const tool = readResourceTool(manager, makeEnv());
    expect(tool.function.name).toBe("read_mcp_resource");
    expect(tool.function.parameters.required).toContain("server");
    expect(tool.function.parameters.required).toContain("uri");
  });

  it("服务器未连接时提示先 load_mcp", async () => {
    const manager = mockManager({
      getState: vi.fn(() => "disconnected" as const),
    });
    const tool = readResourceTool(manager, makeEnv());
    const result = await tool.callback({ server: "github", uri: "file:///README.md" });
    expect(result).toContain("Call load_mcp to connect");
  });

  it("成功读取资源", async () => {
    const mockClient = {
      readResource: vi.fn().mockResolvedValue({
        contents: [{ text: "# Document content" }],
      }),
    };
    const manager = mockManager({
      getState: vi.fn(() => "connected" as const),
      getClient: vi.fn(() => mockClient),
    });
    const tool = readResourceTool(manager, makeEnv());
    const result = await tool.callback({ server: "github", uri: "file:///README.md" });
    expect(result).toBe("# Document content");
  });

  it("读取失败时返回错误", async () => {
    const mockClient = {
      readResource: vi.fn().mockRejectedValue(new Error("Resource not found")),
    };
    const manager = mockManager({
      getState: vi.fn(() => "connected" as const),
      getClient: vi.fn(() => mockClient),
    });
    const tool = readResourceTool(manager, makeEnv());
    const result = await tool.callback({ server: "github", uri: "file:///missing" });
    expect(result).toContain("Failed to read");
    expect(result).toContain("Resource not found");
  });

  it("二进制资源不再被丢弃：无上传能力时内联为 image_url", async () => {
    const mockClient = {
      readResource: vi.fn().mockResolvedValue({
        contents: [{ uri: "file:///p.png", mimeType: "image/png", blob: "GGGG" }],
      }),
    };
    const manager = mockManager({
      getState: vi.fn(() => "connected" as const),
      getClient: vi.fn(() => mockClient),
    });
    const tool = readResourceTool(manager, makeEnv());
    const result = await tool.callback({ server: "github", uri: "file:///p.png" });
    expect(result).toEqual([
      { type: "image_url", image_url: { url: "data:image/png;base64,GGGG" } },
    ]);
  });

  it("端点声明 Files API 能力时，资源图片上传为 file 块", async () => {
    const mockClient = {
      readResource: vi.fn().mockResolvedValue({
        contents: [{ uri: "file:///p.png", mimeType: "image/png", blob: "GGGG" }],
      }),
    };
    const manager = mockManager({
      getState: vi.fn(() => "connected" as const),
      getClient: vi.fn(() => mockClient),
    });
    const tool = readResourceTool(manager, makeEnv(filesApiConfig()));
    const result = await tool.callback({ server: "github", uri: "file:///p.png" }, visionCtx);
    expect(result).toEqual([{ type: "file", file_id: "file-mcp-1" }]);
    expect(mockUpload).toHaveBeenCalledTimes(1);
  });

  it("文本资源超限时落盘 result.txt 并只返回头尾预览（与 call_mcp_tool 同一开关门）", async () => {
    const long = "x".repeat(500);
    const tool = readResourceTool(
      mockManager({
        getState: vi.fn(() => "connected" as const),
        getClient: vi.fn(() => ({
          readResource: vi.fn().mockResolvedValue({
            contents: [{ uri: "file:///big.txt", mimeType: "text/plain", text: long }],
          }),
        })),
      }),
      makeEnv({ maxToolOutput: 50 } as Partial<AppConfig>),
    );
    const result = await tool.callback({ server: "github", uri: "file:///big.txt" });
    expect(typeof result).toBe("string");
    expect(result as string).toContain("Text output too large");
    expect(result as string).toContain("result.txt");
    // 这条同样真的落了盘（只断言「警告里有 result.txt」不够），所以要自己擦
    cleanupDumpDir(
      dirname(
        (JSON.parse(result as string) as { files: Record<string, string> }).files["result.txt"],
      ),
    );
  });

  it("文本与二进制混排时保持原序，且纯文本仍返回字符串", async () => {
    const mockClient = {
      readResource: vi.fn().mockResolvedValue({
        contents: [
          { uri: "file:///a.txt", mimeType: "text/plain", text: "First paragraph" },
          { uri: "file:///p.png", mimeType: "image/png", blob: "GGGG" },
          { uri: "file:///b.txt", mimeType: "text/plain", text: "Second paragraph" },
        ],
      }),
    };
    const manager = mockManager({
      getState: vi.fn(() => "connected" as const),
      getClient: vi.fn(() => mockClient),
    });
    const tool = readResourceTool(manager, makeEnv());
    const mixed = (await tool.callback({ server: "github", uri: "file:///x" })) as any[];
    expect(mixed.map((s) => s.type)).toEqual(["text", "image_url", "text"]);

    const textOnly = readResourceTool(
      mockManager({
        getState: vi.fn(() => "connected" as const),
        getClient: vi.fn(() => ({
          readResource: vi.fn().mockResolvedValue({
            contents: [
              { uri: "file:///a.txt", text: "A" },
              { uri: "file:///b.txt", text: "B" },
            ],
          }),
        })),
      }),
      makeEnv(),
    );
    expect(await textOnly.callback({ server: "github", uri: "file:///y" })).toBe("A\nB");
  });
});

describe("signal 透传", () => {
  it("call_mcp_tool 将 ctx.signal 透传给 client.callTool 的 options", async () => {
    const mockClient = {
      callTool: vi.fn().mockResolvedValue({ content: [] }),
    };
    const manager = mockManager({
      getState: vi.fn(() => "connected" as const),
      getClient: vi.fn(() => mockClient),
    });
    const tool = callMcpTool(manager, makeEnv());
    const controller = new AbortController();
    await tool.callback({ server: "github", tool: "echo", arguments: { message: "hi" } }, {
      signal: controller.signal,
    } as any);
    expect(mockClient.callTool).toHaveBeenCalledWith(expect.objectContaining({ name: "echo" }), {
      signal: controller.signal,
    });
  });

  it("read_mcp_resource 将 ctx.signal 透传给 client.readResource 的 options", async () => {
    const mockClient = {
      readResource: vi.fn().mockResolvedValue({ contents: [] }),
    };
    const manager = mockManager({
      getState: vi.fn(() => "connected" as const),
      getClient: vi.fn(() => mockClient),
    });
    const tool = readResourceTool(manager, makeEnv());
    const controller = new AbortController();
    await tool.callback({ server: "github", uri: "file:///README.md" }, {
      signal: controller.signal,
    } as any);
    expect(mockClient.readResource).toHaveBeenCalledWith(
      { uri: "file:///README.md" },
      { signal: controller.signal },
    );
  });
});

describe("权限白名单（filteredMcps）", () => {
  it("未在 filteredMcps 内的 server 即使已连接也不能调用工具", async () => {
    const callTool = vi.fn();
    const manager = mockManager({
      getState: vi.fn(() => "connected" as const),
      getClient: vi.fn(() => ({ callTool })),
    });

    // 只允许 github；slack 在别的 Agent 里连上了，对本 Scope 必须不可见
    const tool = asTestTool(createCallMcpTool(manager, makeEnv(), ["github"]));
    const result = await tool.callback({ server: "slack", tool: "post", arguments: {} });

    expect(String(result)).toContain("is not available here");
    expect(callTool).not.toHaveBeenCalled();
    expect(manager.getClient).not.toHaveBeenCalled();
  });

  it("未在 filteredMcps 内的 server 也不能读资源", async () => {
    const readResource = vi.fn();
    const manager = mockManager({
      getState: vi.fn(() => "connected" as const),
      getClient: vi.fn(() => ({ readResource })),
    });

    const tool = asTestTool(createReadMcpResourceTool(manager, makeEnv(), ["github"]));
    const result = await tool.callback({ server: "slack", uri: "file:///secret.txt" });

    expect(String(result)).toContain("is not available here");
    expect(readResource).not.toHaveBeenCalled();
  });

  it("白名单内的 server 行为不变（仍按连接状态提示）", async () => {
    const manager = mockManager({ getState: vi.fn(() => "disconnected" as const) });
    const tool = asTestTool(createCallMcpTool(manager, makeEnv(), ["github"]));

    const result = await tool.callback({ server: "github", tool: "x", arguments: {} });
    expect(String(result)).toContain('Call load_mcp to connect "github" first');
  });
});
