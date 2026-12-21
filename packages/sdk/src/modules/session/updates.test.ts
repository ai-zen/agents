import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Model } from "@ai-zen/agents-core";
import type { AgentNS, ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import { systemClock } from "../../app/ports.js";
import { Credentials } from "../credential/Credentials.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { TrpcPlugin } from "../../plugins/trpc/index.js";
import { connectHostApi, type ConnectedHostApi } from "../../server-client/connectHostApi.js";
import { MemoryBlobs } from "../../plugins/memory-blobs/MemoryBlobs.js";
import { MemoryStore } from "../../plugins/memory-store/MemoryStore.js";
import {
  pathsUnder,
  tempDir,
  testSeed,
  until,
  seedCatalog,
  writeSettings,
} from "../../../test/bed.js";
import { MemoryStorePlugin } from "../../plugins/memory-store/index.js";
import { MemoryBlobsPlugin } from "../../plugins/memory-blobs/index.js";
import { DefinitionsPlugin } from "../../plugins/definitions/index.js";
import { ConfigPlugin } from "../../plugins/config/index.js";
import { SettingsPlugin } from "../../plugins/settings/index.js";

type StateUpdate = Extract<import("./updates.js").SessionUpdate, { sessionUpdate: "state_update" }>;

const REPLY = "假答复";

const holding = {
  holdNext: false,

  calls: 0,

  release: (): void => {},
};

class HoldingModel extends Model<{ signal?: AbortSignal; onopen?: () => void }> {
  readonly id = "holding";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: false };

  constructor(readonly options: EndpointModelOptions) {
    super();
  }

  async *run(_request: ChatRequest, init?: { onopen?: () => void }): AsyncIterable<AgentNS.Delta> {
    init?.onopen?.();
    holding.calls += 1;
    if (holding.holdNext) {
      holding.holdNext = false;
      await new Promise<void>((resolve) => {
        holding.release = resolve;
      });
      holding.release = () => {};
    }
    yield { content: REPLY };
  }

  protected formatBody(): unknown {
    throw new Error("HoldingModel 覆盖了 run，formatBody 不该被调到");
  }
  protected async post(): Promise<AsyncIterable<unknown>> {
    throw new Error("HoldingModel 覆盖了 run，post 不该被调到");
  }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    throw new Error("HoldingModel 覆盖了 run，formatStream 不该被调到");
  }
  protected formatError(error: unknown): never {
    throw error;
  }
}

const HOLD_FAMILY = "test-holding";
MODEL_FAMILIES[HOLD_FAMILY] = HoldingModel;

const HOLD_CONFIG = {
  version: 2,
  endpoints: [{ id: "holding", baseUrl: "http://127.0.0.1:1/v1", apiKey: "updates-test" }],
  models: [{ id: "holding", endpointId: "holding", modelName: "holding", family: HOLD_FAMILY }],
};

const opened: {
  app?: App;
  client?: ConnectedHostApi;
  root?: string;
}[] = [];

afterEach(async () => {
  holding.holdNext = false;
  holding.release();
  holding.calls = 0;
  for (const one of opened.splice(0)) {
    await one.client?.close();
    await one.app?.stop();
    if (one.root !== undefined) await rm(one.root, { recursive: true, force: true });
  }
});

async function hostWithSession(): Promise<{
  readonly api: ConnectedHostApi["api"];
  readonly sessionId: string;
}> {
  const root = await tempDir("agents-state-stream-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);

  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "State stream testbed",
      messages: [{ role: "system", content: "You are the state stream testbed assistant." }],
      permissions: {
        tools: { allow: ["*"] },
        skills: { allow: [] },
        mcps: { allow: [] },
      },
    }),
    "utf-8",
  );

  await writeSettings(paths, JSON.stringify({ defaultModel: "holding" }));

  const app = new App({
    paths,
    seed: testSeed(),
    log: { warn: () => undefined, error: () => undefined },
  });
  const store = new MemoryStore();
  app.use(new MemoryStorePlugin(store));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  app.use(new SettingsPlugin());
  app.use(new ConfigPlugin());
  app.use(new DefinitionsPlugin());
  seedCatalog(store, HOLD_CONFIG);

  const credentials = new Credentials({ store: new MemoryStore(), clock: systemClock });
  const { token } = credentials.create("state-stream");

  (app as unknown as { credentials: Credentials }).credentials = credentials;

  app.use(new TrpcPlugin({ host: "127.0.0.1", port: 0 }));
  await app.start();
  const url = app.trpc?.url;
  if (url === undefined) throw new Error("这根上没有 app.trpc：用例装的那一颗不见了");

  const client = await connectHostApi(url, { token });
  opened.push({ app, client, root });

  const ensured = await client.api["workspace.ensure"].mutate({ cwd });
  const created = await client.api["session.create"].mutate({
    workspaceId: ensured.workspace.id,
  });
  const sessionId = created.session.id;
  await client.api["session.wake"].mutate({ sessionId });

  return { api: client.api, sessionId };
}

async function watch(
  api: ConnectedHostApi["api"],
  sessionId: string,
): Promise<{ readonly updates: StateUpdate[] }> {
  const updates: StateUpdate[] = [];
  const stream = api["session.update"].subscribe({ sessionId }, (frame) => {
    if (frame.update.sessionUpdate === "state_update") updates.push(frame.update);
  });
  await stream.settled;
  return { updates };
}

function statesOf(updates: readonly StateUpdate[]): string[] {
  return updates.map((update) => update.state);
}

describe("session.update 上那三档状态", () => {
  it("三档都在同一条流上：idle 快照 → pending → running → idle 收尾 → pending → running → idle", async () => {
    const { api, sessionId } = await hostWithSession();
    const { updates } = await watch(api, sessionId);

    await until(() => updates.length > 0, "the snapshot frame");
    expect(statesOf(updates)).toEqual(["idle"]);

    holding.holdNext = true;
    await api["session.push"].mutate({ sessionId, content: "第一句" });
    await until(() => holding.calls >= 1 && statesOf(updates).includes("running"), "这批消息开跑");

    await api["session.push"].mutate({ sessionId, content: "第二句" });

    holding.release();
    await until(
      () => updates.filter((update) => update.state === "idle").length >= 3,
      "两批都收尾",
    );

    expect(statesOf(updates)).toEqual([
      "idle",
      "pending",
      "running",
      "idle",
      "pending",
      "running",
      "idle",
    ]);

    const idles = updates.filter((update) => update.state === "idle");
    expect(idles[0]?.stopReason).toBeUndefined();
    expect(idles[1]?.stopReason).toBe("end_turn");
    expect(idles[2]?.stopReason).toBe("end_turn");
  }, 30_000);

  it("输出闸一开始就关着：队列里压着一条 → pending；开闸跑完 → idle", async () => {
    const { api, sessionId } = await hostWithSession();

    await api["session.gates"].mutate({ sessionId, outputPaused: true });
    await api["session.push"].mutate({ sessionId, content: "压着的那句话" });

    const { updates } = await watch(api, sessionId);
    await until(() => updates.length > 0, "the snapshot frame");

    expect(statesOf(updates)).toEqual(["pending"]);

    const openedSession = await api["session.open"].query({ sessionId });
    expect(openedSession.session.queued).toBe(1);
    expect(openedSession.session.outputPaused).toBe(true);
    expect(openedSession.session.state).toBe("pending");

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(holding.calls).toBe(0);
    expect(statesOf(updates)).toEqual(["pending"]);

    await api["session.continue"].mutate({ sessionId });
    await until(() => statesOf(updates).includes("idle"), "开闸之后那一轮跑完");
    expect(statesOf(updates)).toEqual(["pending", "running", "idle"]);
    expect(holding.calls).toBe(1);
    const settled = await api["session.open"].query({ sessionId });
    expect(settled.session.queued).toBe(0);
    expect(settled.session.state).toBe("idle");
  }, 30_000);
});
