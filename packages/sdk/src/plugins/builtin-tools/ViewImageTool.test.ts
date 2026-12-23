import { describe, expect, it } from "vitest";

import type { ToolCallContext } from "@ai-zen/agents-core";

import { ViewImageTool } from "./ViewImageTool.js";
import type { ToolDeps } from "./BuiltinSource.js";

const ctx = { cwd: "/tmp" } as unknown as ToolCallContext;

describe("view_image 的参数说明与本地路径一致", () => {
  it("path_or_url 只描述本地路径，保留格式与本地 URL 不支持的说明", () => {
    const tool = new ViewImageTool({} as ToolDeps);
    const description = tool.parameters.properties.path_or_url.description;

    expect(description).toContain("Local image path");
    expect(description).toContain("Supported formats: JPEG, PNG, GIF, WebP");
    expect(description).toContain("Local URLs are not supported");
    expect(description).not.toContain("http(s) image URL");
    expect(tool.description).toContain(
      "Remote http(s) URLs and local URLs such as file:// are not supported",
    );
  });

  it("缺少参数时不再提示 http(s) URL", async () => {
    const tool = new ViewImageTool({} as ToolDeps);

    expect(await tool.call({}, ctx)).toBe(
      "view_image requires the path_or_url parameter (a local image path)",
    );
  });
});
