import { describe, expect, it } from "vitest";

import type { ToolCallContext } from "@ai-zen/agents-core";

import type { ToolDeps } from "./BuiltinSource.js";
import { ExecTool, MAX_EXEC_TIMEOUT_MS } from "./ExecTool.js";

const tool = new ExecTool({} as ToolDeps);
const ctx = {} as ToolCallContext;

describe("exec 的 timeout 上限", () => {
  it("没给 timeout 或者不是正数：报参数错", async () => {
    expect(await tool.call({ command: "echo hi", timeout: 0 }, ctx)).toContain(
      'exec expects "timeout"',
    );
  });

  it("超过上限直接拒绝，不跑命令", async () => {
    const said = await tool.call({ command: "echo hi", timeout: MAX_EXEC_TIMEOUT_MS + 1 }, ctx);
    expect(said).toContain(`at most ${MAX_EXEC_TIMEOUT_MS}`);
    expect(said).toContain("async_exec");
  });

  it("描述里写明上限", () => {
    expect(tool.description).toContain(String(MAX_EXEC_TIMEOUT_MS));
    expect(tool.parameters.properties.timeout.description).toContain(String(MAX_EXEC_TIMEOUT_MS));
  });
});
