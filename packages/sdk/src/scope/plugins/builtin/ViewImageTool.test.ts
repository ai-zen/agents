import { describe, it, expect, vi, afterEach } from "vitest";
import { stubModel } from "../../../testing.js";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { ViewImageTool } from "./ViewImageTool.js";
import { makeEnv } from "../../../test-support/test-helpers.js";
import type { AppConfig, UploadFn } from "../../../types/index.js";

/** 上传走依赖注入（ToolEnv.deps.upload），不 mock "openai" 模块 */
const mockUpload = vi.fn<UploadFn>();
const uploadDeps = { upload: mockUpload };

/**
 * 工具运行上下文：端点按 `ctx.agent.model` 反查（`file_id` 是端点维度资源）。
 * 反查不拿 `config.defaultModel` 兜底，所以测试必须显式传当前模型名。
 */
const visionCtx = { agent: { model: stubModel({ id: "ds-vision" }) } } as any;

const deepseekConfig: AppConfig = {
  endpoints: [
    {
      id: "deepseek",
      name: "DeepSeek",
      apiKey: "sk-test",
      baseUrl: "https://api.deepseek.com/v1",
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

afterEach(() => {
  mockUpload.mockReset();
});

describe("ViewImageTool", () => {
  it("工具名称与描述正确", () => {
    const tool = new ViewImageTool(makeEnv("/ws"));
    expect(tool.function.name).toBe("view_image");
    expect(tool.function.description).toContain("View an image and analyze its content");
  });

  it("URL 输入时直接返回 image_url 内容块（不上传）", async () => {
    const tool = new ViewImageTool(makeEnv("/ws"));
    const result = await tool.call({
      path_or_url: "https://example.com/a.jpg",
    });

    expect(result).toEqual([
      { type: "text", text: "Fetched remote image: https://example.com/a.jpg" },
      { type: "image_url", image_url: { url: "https://example.com/a.jpg" } },
    ]);
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it.each([
    ["file:// 协议（含盘符）", "file:///C:/images/pic.png"],
    ["file:// 协议（不含盘符）", "file:///tmp/pic.png"],
    ["localhost", "http://localhost/a.png"],
    ["127.0.0.1", "http://127.0.0.1/a.png"],
    ["[::1]", "http://[::1]/a.png"],
    ["0.0.0.0", "http://0.0.0.0/a.png"],
  ])("本地 URL 拒绝：%s", async (_label, url) => {
    const tool = new ViewImageTool(makeEnv("/ws"));
    const result = await tool.call({ path_or_url: url });
    expect(result).toContain("Local URLs are not supported");
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it("参数说明中声明了不支持本地 URL", () => {
    const tool = new ViewImageTool(makeEnv("/ws"));
    expect(tool.function.description).toContain("Local URLs are not supported");
    const paramDesc =
      ((tool.function.parameters.properties as any).path_or_url as { description?: string })
        .description ?? "";
    expect(paramDesc).toContain("Local URLs are not supported");
  });

  it("本地图片自动通过 Files API 上传并返回 file 内容块", async () => {
    mockUpload.mockResolvedValue("file-api-12345");

    const dir = await fs.mkdtemp(join(tmpdir(), "viewimg-"));
    const imgPath = join(dir, "cat.png");
    await fs.writeFile(imgPath, Buffer.from([1, 2, 3]));

    try {
      const tool = new ViewImageTool(makeEnv(dir, deepseekConfig, uploadDeps));
      const result = await tool.call({ path_or_url: "cat.png" }, visionCtx);

      expect(mockUpload).toHaveBeenCalledTimes(1);
      const uploadArgs = mockUpload.mock.calls[0][0];
      expect(uploadArgs.endpoint.id).toBe("deepseek");
      expect(uploadArgs.filename).toBe("cat.png");
      expect(Array.from(uploadArgs.data)).toEqual([1, 2, 3]);
      expect(result).toEqual([
        { type: "text", text: expect.stringContaining("file-api-12345") },
        { type: "file", file_id: "file-api-12345" },
      ]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("本地绝对路径也可上传", async () => {
    mockUpload.mockResolvedValue("file-api-abc");

    const dir = await fs.mkdtemp(join(tmpdir(), "viewimg-"));
    const imgPath = join(dir, "pic.jpeg");
    await fs.writeFile(imgPath, Buffer.from([1]));

    try {
      const tool = new ViewImageTool(makeEnv(dir, deepseekConfig, uploadDeps));
      const result = await tool.call({ path_or_url: imgPath }, visionCtx);
      expect(result).toContainEqual({ type: "file", file_id: "file-api-abc" });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("本地文件不存在时返回错误", async () => {
    const tool = new ViewImageTool(makeEnv("/ws", deepseekConfig));
    const result = await tool.call({ path_or_url: "missing.png" });
    expect(result).toContain("not found");
  });

  it("不支持的图片格式返回错误", async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), "viewimg-"));
    const txtPath = join(dir, "note.txt");
    await fs.writeFile(txtPath, "hello");

    try {
      const tool = new ViewImageTool(makeEnv(dir, deepseekConfig));
      const result = await tool.call({ path_or_url: "note.txt" });
      expect(result).toContain("Unsupported image format");
      expect(mockUpload).not.toHaveBeenCalled();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("未声明 Files API 能力的端点：本地图片改走 base64 内联（不再需要 deepseek）", async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), "viewimg-"));
    const imgPath = join(dir, "a.png");
    await fs.writeFile(imgPath, Buffer.from([1, 2, 3]));

    try {
      // 没有任何端点/模型配置 → 无上传能力 → 降级为 base64
      const tool = new ViewImageTool(makeEnv(dir, {} as AppConfig));
      const local = await tool.call({ path_or_url: "a.png" });
      const sections = local as any[];
      expect(sections[0].type).toBe("text");
      expect(sections[0].text).toContain("base64");
      expect(sections[1].type).toBe("image_url");
      expect(sections[1].image_url.url).toMatch(/^data:image\/png;base64,/);
      expect(mockUpload).not.toHaveBeenCalled();

      const url = await tool.call({ path_or_url: "https://example.com/a.png" });
      expect(url).toEqual([
        { type: "text", text: "Fetched remote image: https://example.com/a.png" },
        { type: "image_url", image_url: { url: "https://example.com/a.png" } },
      ]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("上传失败：结果是「没看到这张图」+ 原错误，不改走 base64 内联", async () => {
    mockUpload.mockRejectedValue(new Error("File upload failed: HTTP 413"));

    const dir = await fs.mkdtemp(join(tmpdir(), "viewimg-"));
    const imgPath = join(dir, "big.png");
    await fs.writeFile(imgPath, Buffer.from([1, 2, 3]));

    try {
      const tool = new ViewImageTool(makeEnv(dir, deepseekConfig, uploadDeps));
      const result = await tool.call({ path_or_url: "big.png" }, visionCtx);

      expect(mockUpload).toHaveBeenCalledTimes(1);
      expect(result).toBe("Failed to view image: File upload failed: HTTP 413");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("isAvailable: 仅当 Agent 绑定的模型是视觉模型时为 true", () => {
    const config: AppConfig = {
      ...deepseekConfig,
      models: [
        {
          id: "v1",
          name: "V",
          endpointId: "deepseek",
          family: "deepseek-chat",
          modelName: "v1",
          tokenThresholds: { handoff: 1000, guard: 1500 },
          vision: true,
        },
        {
          id: "m1",
          name: "M",
          endpointId: "deepseek",
          family: "deepseek-chat",
          modelName: "m1",
          tokenThresholds: { handoff: 1000, guard: 1500 },
        },
      ],
    };
    const tool = new ViewImageTool(makeEnv("/ws", config));
    const def = (modelId?: string) => ({
      id: "t",
      name: "T",
      messages: [{ role: "system", content: "x" }],
      modelId,
      createdAt: "",
      updatedAt: "",
    });

    // 显式指定视觉模型 → 可用
    expect(tool.isAvailable!(config, def("v1") as any)).toBe(true);
    // 显式指定非视觉模型 → 不可用
    expect(tool.isAvailable!(config, def("m1") as any)).toBe(false);
    // 未指定模型 → 不可用（模型真相源在 Agent 定义上，无隐式默认）
    expect(tool.isAvailable!(config, def() as any)).toBe(false);
  });

  it("缺少 path_or_url 参数时返回错误", async () => {
    const tool = new ViewImageTool(makeEnv("/ws"));
    const result = await tool.call({});
    expect(result).toContain("path_or_url");
  });
});
