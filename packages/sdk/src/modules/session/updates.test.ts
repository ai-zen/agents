import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Model } from "@ai-zen/agents-core";
import type { AgentNS, ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import { systemClock } from "../../app/ports.js";
import { Credentials } from "../credential/Credentials.js";
import { builtinHandlers, builtinProcedures } from "../../link/tables.js";
import type { EndpointModelOptions } from "../models/EndpointModel.js";
import { MODEL_FAMILIES } from "../models/registry.js";
import { listen, type Listening } from "../../server/trpc.js";
import { wsServe } from "../../server/ws.js";
import { connectHostApi, type ConnectedHostApi } from "../../server-client/connectHostApi.js";
import { MemoryBlobs } from "../../store/MemoryBlobs.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import { pathsUnder, tempDir, testSeed, until, seedCatalog } from "../../../test/bed.js";

type StateUpdate = Extract<
  import("./updates.js").SessionUpdate,
  { sessionUpdate: "state_update" }
>;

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
  listing?: Listening;
  client?: ConnectedHostApi;
  root?: string;
}[] = [];

afterEach(async () => {
  holding.holdNext = false;
  holding.release();
  holding.calls = 0;
  for (const one of opened.splice(0)) {
    await one.client?.close();
    await one.listing?.close();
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

  const app = new App({
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),

    settings: { read: async () => JSON.stringify({ defaultModel: "holding" }), write: async () => {} },
    paths,
    seed: testSeed(),

    serve: wsServe(),

    log: { warn: () => undefined, error: () => undefined },
  });
  seedCatalog(app, HOLD_CONFIG);

  await app.settings.load();
  await app.config.reload();
  await app.definitions.load();

  const credentials = new Credentials({ store: new MemoryStore(), clock: systemClock });
  const { token } = credentials.create("state-stream");

  (app as unknown as { credentials: Credentials }).credentials = credentials;

  const listing = await listen({
    app,
    host: "127.0.0.1",
    port: 0,
    procedures: builtinProcedures,
    handlers: builtinHandlers(app),
    discoveryFile: join(root, "host.json"),
    version: "0.0.0-test",
    dataRoot: root,
  });

  const client = await connectHostApi(listing.url, { token });
  opened.push({ listing, client, root });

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
  await api["session.update"].subscribe({ sessionId }, (frame) => {
    if (frame.update.sessionUpdate === "state_update") updates.push(frame.update);
  });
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
    await until(() => holding.calls >= 1 && statesOf(updates).includes("running"), "这一批开跑");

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
    await api["session.push"].mutate({ sessionId, content: "压着的那一句" });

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
