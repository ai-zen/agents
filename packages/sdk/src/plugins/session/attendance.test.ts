import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { TRPCClient, TRPCWebSocketClient } from "@trpc/client";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../../app/App.js";
import { connectHost } from "../../server-client/hostClient.js";
import { MemoryBlobs } from "../memory-blobs/MemoryBlobs.js";
import { MemoryBlobsPlugin } from "../memory-blobs/index.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { MemoryStorePlugin } from "../memory-store/index.js";
import { TrpcPlugin } from "../trpc/index.js";
import type { HostRouter } from "../trpc/router.js";
import {
  pathsUnder,
  seedCatalog,
  tempDir,
  testSeed,
  until,
  writeSettings,
} from "../../../test/bed.js";
import { Sessions } from "./Sessions.js";

const CONFIG = {
  version: 2,
  endpoints: [{ id: "fake", base_url: "http://127.0.0.1:1/v1", api_key: "attendance-test" }],
  text_models: [
    { id: "fake", endpoint_id: "fake", model_name: "fake", family: "chat-completions" },
  ],
};

const opened: { readonly root: string; readonly app: App }[] = [];
const sockets: TRPCWebSocketClient[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) await socket.close().catch(() => {});
  for (const one of opened.splice(0)) {
    await one.app.sessions.closeAll();
    await rm(one.root, { recursive: true, force: true });
  }
});

interface Bench {
  readonly app: App;
  readonly root: string;
  readonly url: string;
  readonly token: string;
  readonly session_id: string;
}

async function bench(): Promise<Bench> {
  const root = await tempDir("agents-attendance-");
  const cwd = join(root, "project");
  await mkdir(cwd, { recursive: true });
  const paths = pathsUnder(root);
  await mkdir(paths.agentsDir, { recursive: true });
  await writeFile(
    join(paths.agentsDir, "default.json"),
    JSON.stringify({
      version: 2,
      id: "default",
      name: "Attendance testbed",
      messages: [{ role: "system", content: "You are the attendance testbed assistant." }],
      permissions: {
        tools: { allow: ["*"] },
        skills: { allow: [] },
        mcps: { allow: [] },
      },
    }),
    "utf-8",
  );
  await writeSettings(paths, JSON.stringify({ default_model: "fake" }));

  const app = new App({
    without: ["sqlite-store", "file-blobs"],
    paths,
    seed: testSeed(),
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });
  app.use(new MemoryStorePlugin(new MemoryStore()));
  app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
  await seedCatalog(paths, CONFIG);
  app.use(new TrpcPlugin({ host: "127.0.0.1", port: 0 }));
  await app.start();
  opened.push({ app, root });

  const url = app.trpc.url;
  if (url === undefined) throw new Error("app.trpc 还没绑上端口");
  const workspace = await app.workspaces.ensure(cwd);
  const row = await app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
  return {
    app,
    root,
    url,
    token: (await app.credentials.create("attendance")).token,
    session_id: row.id,
  };
}

async function connect(
  at: Bench,
): Promise<{ readonly client: TRPCClient<HostRouter>; readonly socket: TRPCWebSocketClient }> {
  const { client, socket } = await connectHost(at.url, { token: at.token });
  sockets.push(socket);
  return { client, socket };
}

describe("会话值守", () => {
  it("默认无人值守；置位、撤销都会反映在会话视图上", async () => {
    const at = await bench();
    const { client } = await connect(at);

    const opened = await client.session.open.query({ session_id: at.session_id });
    expect(opened.session.attended).toBe(false);
    expect((await client.session.list.query({})).sessions[0]?.attended).toBe(false);

    const held = await client.session.attend.mutate({
      session_id: at.session_id,
      attended: true,
    });
    expect(held.session.attended).toBe(true);
    expect((await client.session.open.query({ session_id: at.session_id })).session.attended).toBe(
      true,
    );

    const released = await client.session.attend.mutate({
      session_id: at.session_id,
      attended: false,
    });
    expect(released.session.attended).toBe(false);
    expect((await client.session.open.query({ session_id: at.session_id })).session.attended).toBe(
      false,
    );
  });

  it("多个客户端同时值守同一会话：全部撤销后才算无人值守", async () => {
    const at = await bench();
    const first = await connect(at);
    const second = await connect(at);

    await first.client.session.attend.mutate({ session_id: at.session_id, attended: true });
    await second.client.session.attend.mutate({ session_id: at.session_id, attended: true });
    expect(at.app.sessions.isAttended(at.session_id)).toBe(true);

    await first.client.session.attend.mutate({ session_id: at.session_id, attended: true });
    await first.client.session.attend.mutate({ session_id: at.session_id, attended: false });
    expect(at.app.sessions.isAttended(at.session_id)).toBe(true);

    const released = await second.client.session.attend.mutate({
      session_id: at.session_id,
      attended: false,
    });
    expect(released.session.attended).toBe(false);
    expect(at.app.sessions.isAttended(at.session_id)).toBe(false);
  });

  it("连接断开：服务端清掉该连接持有的值守，其他连接不受影响", async () => {
    const at = await bench();
    const workspace = await at.app.workspaces.ensure(join(at.root, "project"));
    const other = await at.app.sessions.create({ workspace_id: workspace.id, agent_id: "default" });
    const first = await connect(at);
    const second = await connect(at);

    await first.client.session.attend.mutate({ session_id: at.session_id, attended: true });
    await second.client.session.attend.mutate({ session_id: other.id, attended: true });

    await first.socket.close();
    await until(
      () => !at.app.sessions.isAttended(at.session_id),
      "第一条连接断开后它持有的值守被清掉",
    );
    expect(at.app.sessions.isAttended(other.id)).toBe(true);

    await second.socket.close();
    await until(() => !at.app.sessions.isAttended(other.id), "第二条连接断开后它持有的值守被清掉");
  });

  it("会话关闭与删除都会清掉值守", async () => {
    const at = await bench();
    const { client } = await connect(at);

    await client.session.attend.mutate({ session_id: at.session_id, attended: true });
    const closed = await client.session.close.mutate({ session_id: at.session_id });
    expect(closed.session.attended).toBe(false);
    expect(at.app.sessions.isAttended(at.session_id)).toBe(false);

    await client.session.attend.mutate({ session_id: at.session_id, attended: true });
    await client.session.delete.mutate({ session_id: at.session_id });
    expect(at.app.sessions.isAttended(at.session_id)).toBe(false);
  });

  it("值守只在内存：不写会话行，也不从存储里读回来", async () => {
    const at = await bench();
    const { client } = await connect(at);
    const before = structuredClone(await at.app.store.sessions.get(at.session_id));

    await client.session.attend.mutate({ session_id: at.session_id, attended: true });
    expect(await at.app.store.sessions.get(at.session_id)).toEqual(before);
    expect(await at.app.store.sessions.get(at.session_id)).not.toHaveProperty("attended");

    const fresh = new Sessions(at.app);
    expect(fresh.isAttended(at.session_id)).toBe(false);
    expect((await fresh.viewOf(at.session_id)).attended).toBe(false);
  });
});
