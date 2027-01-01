import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { factoryAgentsOf, factoryDocuments } from "../factory/index.js";
import { pathsFor } from "./paths.js";
import { MemoryBlobs } from "../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryBlobsPlugin } from "../plugins/memory-blobs/index.js";
import { MemoryStore } from "../plugins/memory-store/MemoryStore.js";
import { MemoryStorePlugin } from "../plugins/memory-store/index.js";
import { testSeed } from "../../test/bed.js";
import { App } from "./App.js";

async function deps() {
  const root = await mkdtemp(join(tmpdir(), "agents-seed-"));
  return {
    without: ["sqlite-store", "file-blobs"] as const,
    paths: { ...pathsFor(root), homeDir: root },
  };
}

function withMemory(app: App): App {
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  return app;
}

describe("AppDeps.seed：出厂清单可选，缺省用出厂那一份", () => {
  it("传了 seed：`app.seed` 交回的就是交进去的那一份", async () => {
    const seed = testSeed();
    const app = withMemory(new App({ ...(await deps()), seed }));

    expect(app.seed).toBe(seed);
    expect(app.seed.settings.default_agent).toBe("default");
  });

  it("完全没交 seed：构造照常成功，`app.seed` 是出厂清单", async () => {
    const app = withMemory(new App(await deps()));

    expect(app.seed.settings.default_agent).toBe("default");
    expect(app.seed.models.text_models.length).toBe(114);
    expect(app.seed.mcp.mcp_servers["socket-pty"]).toBeDefined();
  });

  it("显式 `seed: undefined`：同样落回出厂清单", async () => {
    const app = withMemory(new App({ ...(await deps()), seed: undefined }));

    expect(app.seed.settings.default_agent).toBe("default");
    expect(app.seed.models.text_models.length).toBe(114);
    expect(app.seed.mcp.mcp_servers["socket-pty"]).toBeDefined();
  });

  it("`factoryDocuments()` 每交一份都是新的：改一份不影响另一份，更不改到常量", async () => {
    const first = factoryDocuments();
    const second = factoryDocuments();

    const mutable = first.models as unknown as { endpoints: { id: string }[] };
    mutable.endpoints.push({ id: "added-by-a-test" });
    expect(second.models.endpoints.some((row) => row.id === "added-by-a-test")).toBe(false);
    expect(factoryDocuments().models.endpoints.some((row) => row.id === "added-by-a-test")).toBe(
      false,
    );

    expect(second.models.endpoints.length).toBe(11);
    expect(second.models.text_models.length).toBe(114);
    expect(second.models.image_models.length).toBe(4);
    expect(second.mcp.mcp_servers["socket-pty"]).toBeDefined();
  });
});

describe("出厂预装助手定义：default / router / worker", () => {
  it("三份预装定义都在，各自的描述、提示词与 worker 的权限符合约定", () => {
    const agents = factoryDocuments().agents;
    expect(agents.map((one) => one.id)).toEqual(["default", "router", "worker"]);
    for (const one of agents) {
      expect(one.description.trim()).not.toBe("");
    }
    const router = agents.find((one) => one.id === "router")!;
    expect(router.messages[0]!.content).toContain("Router");
    expect(router.messages[0]!.content).toContain(
      "Read files, search, and run quick read-only checks yourself",
    );
    expect(router.messages[0]!.content).toContain("Do everything else through other sessions");
    expect(router.messages[0]!.content).toContain(
      "Reuse a session only when the new task is directly related",
    );
    expect(router.messages[0]!.content).toContain("post_message");
    const worker = agents.find((one) => one.id === "worker")!;
    expect(worker.permissions.tools).toEqual({ deny: ["create_session"] });
    expect(worker.permissions.skills).toEqual({ allow: ["*"] });
    expect(worker.messages[0]!.content).toContain("Worker");
    const fallback = agents.find((one) => one.id === "default")!;
    expect(fallback.messages[0]!.content).toContain("Do simple tasks yourself");
    for (const one of agents) {
      expect(one.messages[0]!.content).toContain("./.ai-zen/TODO.md");
      expect(one.messages[0]!.content).toContain("only the task itself");
    }
  });

  it("默认 App 起起来：三份预装定义都写进 agents 目录，router 改过还能 reset 回出厂", async () => {
    const d = await deps();
    const app = withMemory(new App(d));
    await app.start();
    try {
      const { readdir } = await import("node:fs/promises");
      expect((await readdir(d.paths.agentsDir)).sort()).toEqual([
        "default.json",
        "router.json",
        "worker.json",
      ]);
      await app.agents.update("router", {
        messages: [{ role: "system", content: "被改过的 router 提示词" }],
      });
      expect(app.agents.document("router")?.messages).toEqual([
        { role: "system", content: "被改过的 router 提示词" },
      ]);
      await app.agents.reset("router");
      expect(
        (app.agents.document("router")?.messages as { content: string }[])[0]?.content,
      ).toContain("Router");
    } finally {
      await app.stop();
    }
  });
});

describe("出厂模型目录", () => {
  it("每个端点恰有一条 primary 模型，模型 id 不重复且都挂在已有端点下", () => {
    const models = factoryDocuments().models;
    const endpointIds = new Set(models.endpoints.map((one) => one.id));
    expect(new Set(models.text_models.map((one) => one.id)).size).toBe(models.text_models.length);
    for (const one of models.text_models) expect(endpointIds.has(one.endpoint_id)).toBe(true);
    for (const endpoint of models.endpoints) {
      const primaries = models.text_models.filter(
        (one) => one.endpoint_id === endpoint.id && one.primary === true,
      );
      expect(primaries.map((one) => one.id)).toHaveLength(1);
    }
  });
});

describe("官方技能：ai-zen", () => {
  const files = [
    "SKILL.md",
    "settings.md",
    "agents.md",
    "capabilities.md",
    "plugins.md",
    "sessions.md",
    "schedules.md",
  ];

  it("出厂清单带一份 ai-zen 技能：SKILL.md 带合法 frontmatter，并列出子文件", () => {
    const skill = factoryDocuments().skills.find((one) => one.id === "ai-zen");
    expect(skill).toBeDefined();
    expect(skill!.files.map((file) => file.path)).toEqual(files);
    const body = skill!.files[0]!.content;
    expect(body.startsWith("---\nname: ai-zen\ndescription: ")).toBe(true);
    for (const name of files.slice(1)) {
      expect(body).toContain(`(${name})`);
    }
  });

  it("默认 App 起起来：技能写进数据根的 skills/ai-zen；已有的同名技能目录不再改写", async () => {
    const d = await deps();
    const first = withMemory(new App(d));
    await first.start();
    const dir = join(d.paths.generationDir, "skills", "ai-zen");
    try {
      expect((await readdir(dir)).sort()).toEqual([...files].sort());
      expect(
        (await readFile(join(dir, "SKILL.md"), "utf-8")).startsWith("---\nname: ai-zen\n"),
      ).toBe(true);
      await writeFile(join(dir, "SKILL.md"), "mine", "utf-8");
    } finally {
      await first.stop();
    }

    const second = withMemory(new App(d));
    await second.start();
    try {
      expect(await readFile(join(dir, "SKILL.md"), "utf-8")).toBe("mine");
    } finally {
      await second.stop();
    }
  });
});

describe("出厂定义里的平台提示：PowerShell 那句只在 win32 出现", () => {
  it("win32 的三份提示词都带 PowerShell 那句；其他平台一个字都不带", () => {
    const win = factoryAgentsOf("win32");
    const linux = factoryAgentsOf("linux");
    for (const one of win) {
      expect(one.messages[0]!.content).toContain(
        "On Windows, shell commands run PowerShell (powershell.exe), not in cmd.exe.",
      );
      expect(one.messages[0]!.content).toContain("Current operating system: win32.");
    }
    for (const one of linux) {
      expect(one.messages[0]!.content).not.toContain("PowerShell");
      expect(one.messages[0]!.content).toContain("Current operating system: linux.");
    }
  });
});
