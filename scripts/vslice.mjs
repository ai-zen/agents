import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createTRPCClient, createWSClient, wsLink } from "@trpc/client";

import { pathsFor } from "../packages/sdk/dist/host/paths.js";
import { writeCatalog } from "./catalog.mjs";
import { startFake } from "./fake.mjs";
import {
  App,
  MemoryBlobs,
  SqliteStore,
  asyncTasks,
  builtinTools,
  factoryDocuments,
  guard,
  handoff,
  mcp,
  peerSessions,
  skills,
  userTools,
} from "../packages/sdk/dist/index.js";

import { sessionUpdateFrameSchema, sessionUpdates } from "../packages/sdk/dist/session/updates.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_ROOT = "/tmp/vslice-root";
const PROJECT_DIR = resolve(DATA_ROOT, "proj");

const DATA_PATHS = pathsFor(DATA_ROOT);
const DATABASE_FILE = DATA_PATHS.databaseFile;

const HOST_PLUGINS = [
  builtinTools,
  asyncTasks,
  userTools,
  skills,
  mcp,
  peerSessions,
  handoff,
  guard,
];

const MODEL_ROOT = "/tmp/vslice-root-model";
const MODEL_PATHS = pathsFor(MODEL_ROOT);
const MODEL_AGENT_FILE = resolve(MODEL_PATHS.agentsDir, "agent-a.json");

const MODEL_A = "vslice-model-a";
const MODEL_B = "vslice-model-b";

const EDIT_ROOT = "/tmp/vslice-root-edit";
const EDIT_PROJECT_DIR = resolve(EDIT_ROOT, "proj");
const EDIT_PATHS = pathsFor(EDIT_ROOT);
const EDIT_MODEL_A = "edit-model-a";
const EDIT_MODEL_B = "edit-model-b";

const WIRE_A = "edit-a";
const WIRE_B = "edit-b";
const REPLY = "你好，这是第一句。";

const TITLE_ROOT = "/tmp/vslice-root-title";
const TITLE_PROJECT_DIR = resolve(TITLE_ROOT, "proj");
const TITLE_PATHS = pathsFor(TITLE_ROOT);
const TITLE_MODEL = "title-model";

const TITLE_ANSWER_A = "“会话起名的第一版标题。”";
const TITLE_NAME_A = "会话起名的第一版标题";
const TITLE_ANSWER_B = "「第二个标题」";
const TITLE_NAME_B = "第二个标题";
const TITLE_ANSWER_BAD = "……";

const REWIND_ROOT = "/tmp/vslice-root-rewind";
const REWIND_PROJECT_DIR = resolve(REWIND_ROOT, "proj");
const REWIND_PATHS = pathsFor(REWIND_ROOT);
const REWIND_MODEL = "rewind-model";

const CASCADE_ROOT = "/tmp/vslice-root-cascade";
const CASCADE_PROJECT_DIR = resolve(CASCADE_ROOT, "proj");
const CASCADE_PATHS = pathsFor(CASCADE_ROOT);
const CASCADE_MODEL = "cascade-model";

const ASSET_ROOT = "/tmp/vslice-root-asset";
const ASSET_PROJECT_DIR = resolve(ASSET_ROOT, "proj");
const ASSET_PATHS = pathsFor(ASSET_ROOT);
const ASSET_AGENT_FILE = resolve(ASSET_PATHS.agentsDir, "asset-agent.json");
const ASSET_AGENT_ID = "asset-agent";
const ASSET_MODEL = "asset-model";
const ASSET_PICTURE = resolve(ASSET_PROJECT_DIR, "picture.png");

const ASSET_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const STATE_ROOT = "/tmp/vslice-root-state";
const STATE_PROJECT_DIR = resolve(STATE_ROOT, "proj");
const STATE_PATHS = pathsFor(STATE_ROOT);
const STATE_MODEL = "state-model";

const NOTICE_ROOT = "/tmp/vslice-root-notice";
const NOTICE_PROJECT_DIR = resolve(NOTICE_ROOT, "proj");
const NOTICE_PATHS = pathsFor(NOTICE_ROOT);
const NOTICE_DATABASE_FILE = NOTICE_PATHS.databaseFile;
const NOTICE_MODEL = "notice-model";

const GUARD_ROOT = "/tmp/vslice-root-guard";
const GUARD_PROJECT_DIR = resolve(GUARD_ROOT, "proj");
const GUARD_PATHS = pathsFor(GUARD_ROOT);
const GUARD_AGENT_FILE = resolve(GUARD_PATHS.agentsDir, "guarded-agent.json");
const GUARD_AGENT_ID = "guarded-agent";
const GUARD_MODEL = "guard-model";

const INBOX_ROOT = "/tmp/vslice-root-inbox";
const INBOX_PROJECT_DIR = resolve(INBOX_ROOT, "proj");
const INBOX_PATHS = pathsFor(INBOX_ROOT);
const INBOX_MODEL = "inbox-model";

const LEVELS_ROOT = "/tmp/vslice-root-levels";
const LEVELS_PROJECT_DIR = resolve(LEVELS_ROOT, "proj");
const LEVELS_PATHS = pathsFor(LEVELS_ROOT);
const LEVELS_MODEL = "levels-model";
const PLAIN_MODEL = "plain-model";

const LEVELS = ["off", "low", "high"];

const WHOLE_ROOT = "/tmp/vslice-root-whole";
const WHOLE_PROJECT_DIR = resolve(WHOLE_ROOT, "proj");
const WHOLE_PATHS = pathsFor(WHOLE_ROOT);
const WHOLE_MODEL = "whole-model";

const CALL_ID = "whole-call-1";
const CALL_NAME = "whole_probe";
const CALL_ARGUMENTS = { path: "note.txt" };

const THOUGHT = "先看一眼那个文件，再决定说什么。";

const HANDOFF_DOC =
  "# 交接文档\n\n上一代把活干到一半，账都在这里：改过哪些文件、还剩哪几步。\n".repeat(12);

const DEFAULT_TOTAL_TOKENS = 28;

const GUARD_LINE = 10;
const GUARD_LINE_RAISED = 1_000_000;

const CASCADE_KEPT_FILE = resolve(CASCADE_PROJECT_DIR, "note.txt");

const STEP_TIMEOUT_MS = 20000;

const POLL_MS = 20;

const failures = [];

const stops = [];

function check(name, ok, want, got) {
  if (ok) {
    console.log(`ok   ${name}`);
    return;
  }
  failures.push(name);
  console.log(`FAIL ${name} want=${want} got=${got}`);
}

function describe(cause) {
  return cause instanceof Error ? cause.message : String(cause);
}

function sleep(ms) {
  return new Promise((resolveLater) => setTimeout(resolveLater, ms));
}

async function failureOf(call) {
  try {
    await call();
    return undefined;
  } catch (cause) {
    return cause;
  }
}

function seedHostConfig(baseUrl) {
  writeCatalog(DATA_ROOT, {
    endpoint: {
      id: "vslice-endpoint",
      name: "Vslice fake endpoint",
      apiKey: "vslice",
      baseUrl,
      description: "The fake endpoint of this run",
    },
    models: [
      {
        id: "fake-model",
        name: "fake-model",
        endpointId: "vslice-endpoint",
        modelName: "fake-model",
        family: "chat-completions",
        vision: false,
      },
    ],
    settings: { autoTitle: false, defaultModel: "fake-model" },
  });
}

function startHost(baseUrl, dataRoot = DATA_ROOT) {
  const env = { ...process.env };

  delete env.FAKE_LLM_URL;
  delete env.FAKE_LLM_KEY;
  if (baseUrl !== undefined) {
    env.FAKE_LLM_URL = baseUrl;
    env.FAKE_LLM_KEY = "vslice";
  }
  const child = spawn(
    process.execPath,
    [
      resolve(REPO_ROOT, "packages/host/dist/cli.js"),
      "serve",
      "--ai-zen-dir",
      dataRoot,
      "--port",
      "0",
    ],
    {
      cwd: REPO_ROOT,
      env,
      stdio: ["ignore", "inherit", "pipe"],
    },
  );
  child.stderr.setEncoding("utf8");

  const url = new Promise((resolveUrl, rejectUrl) => {
    let seen = "";
    const timer = setTimeout(() => {
      rejectUrl(new Error(`host printed no address within ${STEP_TIMEOUT_MS}ms: ${seen}`));
    }, STEP_TIMEOUT_MS);
    child.stderr.on("data", (chunk) => {
      seen += chunk;
      process.stderr.write(chunk);
      const found = /ws:\/\/[^\s)]+/.exec(seen);
      if (found === null) return;
      clearTimeout(timer);
      resolveUrl(found[0]);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      rejectUrl(new Error(`host exited with code ${code}: ${seen}`));
    });
  });

  return { child, url };
}

function wsClientOf(url, dataRoot = DATA_ROOT) {
  const token = readFileSync(pathsFor(dataRoot).tokenFile, "utf8").trim();
  return createWSClient({ url, connectionParams: { token } });
}

async function resetDatabase() {
  for (const suffix of ["", "-wal", "-shm"]) {
    await rm(`${DATABASE_FILE}${suffix}`, { force: true });
  }
}

async function writeJson(file, value) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function writeModelRoot(baseUrl, options) {
  const endpointId = "vslice-endpoint";
  writeCatalog(MODEL_ROOT, {
    endpoint: {
      id: endpointId,
      name: "Vslice fake endpoint",
      apiKey: "vslice",
      baseUrl,
      description: "The fake endpoint of this run",
    },
    models: [MODEL_A, MODEL_B].map((id) => ({
      id,
      name: id,
      endpointId,
      modelName: "fake-model",
      family: "chat-completions",
      vision: false,
    })),
    settings: options.defaultModel === null ? {} : { defaultModel: options.defaultModel },
  });
  await writeJson(MODEL_AGENT_FILE, {
    version: 2,
    id: "agent-a",
    name: "Agent A",
    description: "An agent bound to its own model",
    permissions: {
      tools: { allow: ["*"] },
      skills: { allow: ["*"] },
      mcps: { allow: ["*"] },
    },
    createdAt: "2026-12-10T00:00:00.000Z",
    updatedAt: "2026-12-10T00:00:00.000Z",
    ...(options.agentModelId === null ? {} : { modelId: options.agentModelId }),
  });
}

async function writeEditRoot(baseUrl) {
  const endpointId = "vslice-edit-endpoint";
  writeCatalog(EDIT_ROOT, {
    endpoint: {
      id: endpointId,
      name: "Vslice edit endpoint",
      apiKey: "vslice",
      baseUrl,
      description: "The fake endpoint of this run",
    },
    models: [
      { id: EDIT_MODEL_A, name: "Edit A", endpointId, modelName: WIRE_A },
      { id: EDIT_MODEL_B, name: "Edit B", endpointId, modelName: WIRE_B },
    ].map((model) => ({ ...model, family: "chat-completions", vision: false })),
    settings: { defaultModel: EDIT_MODEL_A },
  });
}

async function writeTitleRoot(baseUrl) {
  const endpointId = "vslice-title-endpoint";
  writeCatalog(TITLE_ROOT, {
    endpoint: {
      id: endpointId,
      name: "Vslice title endpoint",
      apiKey: "vslice",
      baseUrl,
      description: "The fake endpoint of the titling run",
    },
    models: [
      {
        id: TITLE_MODEL,
        name: "Title Model",
        endpointId,
        modelName: "title-model-name",
        family: "chat-completions",
        vision: false,
      },
    ],
    settings: { defaultModel: TITLE_MODEL },
  });
}

async function writeRewindRoot(baseUrl) {
  const endpointId = "vslice-rewind-endpoint";
  writeCatalog(REWIND_ROOT, {
    endpoint: {
      id: endpointId,
      name: "Vslice rewind endpoint",
      apiKey: "vslice",
      baseUrl,
      description: "The fake endpoint of the rewind run",
    },
    models: [
      {
        id: REWIND_MODEL,
        name: "Rewind Model",
        endpointId,
        modelName: "rewind-model-name",
        family: "chat-completions",
        vision: false,
      },
    ],
    settings: { defaultModel: REWIND_MODEL },
  });
}

async function writeCascadeRoot(baseUrl) {
  const endpointId = "vslice-cascade-endpoint";
  writeCatalog(CASCADE_ROOT, {
    endpoint: {
      id: endpointId,
      name: "Vslice cascade endpoint",
      apiKey: "vslice",
      baseUrl,
      description: "The fake endpoint of the delete run",
    },
    models: [
      {
        id: CASCADE_MODEL,
        name: "Cascade Model",
        endpointId,
        modelName: "cascade-model-name",
        family: "chat-completions",
        vision: false,
      },
    ],
    settings: { defaultModel: CASCADE_MODEL },
  });
}

async function writeAssetRoot(baseUrl) {
  const endpointId = "vslice-asset-endpoint";
  writeCatalog(ASSET_ROOT, {
    endpoint: {
      id: endpointId,
      name: "Vslice asset endpoint",
      apiKey: "vslice",
      baseUrl,
      description: "The fake endpoint of the asset run",
    },
    models: [
      {
        id: ASSET_MODEL,
        name: "Asset Model",
        endpointId,
        modelName: "asset-model-name",
        family: "chat-completions",
        vision: true,
      },
    ],
    settings: { defaultModel: ASSET_MODEL },
  });
  await writeJson(ASSET_AGENT_FILE, {
    version: 2,
    id: ASSET_AGENT_ID,
    name: "Asset agent",
    permissions: { allow: { tools: ["*"], skills: [], mcps: [] } },
  });
}

async function writeStateRoot(baseUrl) {
  const endpointId = "vslice-state-endpoint";
  writeCatalog(STATE_ROOT, {
    endpoint: {
      id: endpointId,
      name: "Vslice state endpoint",
      apiKey: "vslice",
      baseUrl,
      description: "The fake endpoint of the state run",
    },
    models: [
      {
        id: STATE_MODEL,
        name: "State Model",
        endpointId,
        modelName: "state-model-name",
        family: "chat-completions",
        vision: false,
      },
    ],
    settings: { defaultModel: STATE_MODEL },
  });
}

async function writeNoticeRoot(baseUrl) {
  const endpointId = "vslice-notice-endpoint";
  writeCatalog(NOTICE_ROOT, {
    endpoint: {
      id: endpointId,
      name: "Vslice notice endpoint",
      apiKey: "vslice",
      baseUrl,
      description: "The fake endpoint of the notice run",
    },
    models: [
      {
        id: NOTICE_MODEL,
        name: "Notice Model",
        endpointId,
        modelName: "notice-model-name",
        family: "chat-completions",
        vision: false,
      },
    ],
    settings: { defaultModel: NOTICE_MODEL },
  });
}

function openNoticeApp() {
  const app = new App({

    seed: factoryDocuments(),
    store: new SqliteStore(NOTICE_DATABASE_FILE),
    blobs: new MemoryBlobs(),
    paths: {
      ...NOTICE_PATHS,
    },
  });
  for (const plugin of HOST_PLUGINS) app.install(plugin);
  return app;
}

async function writeGuardRoot(baseUrl, guard) {
  const endpointId = "vslice-guard-endpoint";
  writeCatalog(GUARD_ROOT, {
    endpoint: {
      id: endpointId,
      name: "Vslice guard endpoint",
      apiKey: "vslice",
      baseUrl,
      description: "The fake endpoint of the guard run",
    },
    models: [
      {
        id: GUARD_MODEL,
        name: "Guard Model",
        endpointId,
        modelName: "guard-model-name",
        family: "chat-completions",
        vision: false,
      },
    ],
    settings: { defaultModel: GUARD_MODEL },
  });
  await writeJson(GUARD_AGENT_FILE, {
    version: 2,
    id: GUARD_AGENT_ID,
    name: "Guarded agent",
    permissions: { allow: { tools: ["*"], skills: [], mcps: [] } },
    tokenThresholds: { handoff: 400_000, guard },
  });
}

async function writeInboxRoot(baseUrl) {
  const endpointId = "vslice-inbox-endpoint";
  writeCatalog(INBOX_ROOT, {
    endpoint: {
      id: endpointId,
      name: "Vslice inbox endpoint",
      apiKey: "vslice",
      baseUrl,
      description: "The fake endpoint of the inbox run",
    },
    models: [
      {
        id: INBOX_MODEL,
        name: "Inbox Model",
        endpointId,
        modelName: "inbox-model-name",
        family: "chat-completions",
        vision: false,
      },
    ],
    settings: { defaultModel: INBOX_MODEL },
  });
}

async function writeLevelsRoot(baseUrl) {
  const endpointId = "vslice-levels-endpoint";
  writeCatalog(LEVELS_ROOT, {
    endpoint: {
      id: endpointId,
      name: "Vslice levels endpoint",
      apiKey: "vslice",
      baseUrl,
      description: "The fake endpoint of the levels run",
    },
    models: [
      {
        id: LEVELS_MODEL,
        name: "Levels Model",
        endpointId,
        modelName: "levels-model-name",
        family: "chat-completions",
        vision: false,
        reasoningLevels: LEVELS,
      },
      {
        id: PLAIN_MODEL,
        name: "Plain Model",
        endpointId,
        modelName: "plain-model-name",
        family: "chat-completions",
        vision: false,
      },
    ],
    settings: { defaultModel: LEVELS_MODEL },
  });
}

async function writeWholeRoot(baseUrl) {
  const endpointId = "vslice-whole-endpoint";
  writeCatalog(WHOLE_ROOT, {
    endpoint: {
      id: endpointId,
      name: "Vslice whole endpoint",
      apiKey: "vslice",
      baseUrl,
      description: "The fake endpoint of the whole-message run",
    },
    models: [
      {
        id: WHOLE_MODEL,
        name: "Whole Model",
        endpointId,
        modelName: "whole-model-name",
        family: "chat-completions",
        vision: false,
      },
    ],
    settings: { defaultModel: WHOLE_MODEL },
  });
}

async function stopHost(target) {
  if (target === undefined) return;
  if (target.child.exitCode !== null || target.child.signalCode !== null) return;
  target.child.kill("SIGTERM");
  await new Promise((resolveExit) => target.child.once("exit", resolveExit));
}

async function stopHostHard(target) {
  if (target === undefined) return;
  if (target.child.exitCode !== null || target.child.signalCode !== null) return;
  target.child.kill("SIGTERM");
  const exited = await Promise.race([
    new Promise((resolveExit) => target.child.once("exit", () => resolveExit(true))),
    sleep(2000).then(() => false),
  ]);
  if (exited) return;
  target.child.kill("SIGKILL");
  await new Promise((resolveExit) => target.child.once("exit", resolveExit));
}

function subscribeFrames(client, name, input, pick = (frame) => frame) {
  const frames = [];
  let failure;
  let completed = false;

  const subscription = client[name].subscribe(input, {
    onData: (frame) => {
      frames.push(pick(frame));
    },
    onError: (cause) => {
      failure = cause;
    },
    onComplete: () => {
      completed = true;
    },
  });
  stops.push(() => subscription.unsubscribe());

  return {
    frames,
    get failure() {
      return failure;
    },
    get completed() {
      return completed;
    },

    async until(predicate, what) {
      const deadline = Date.now() + STEP_TIMEOUT_MS;
      for (;;) {
        if (failure !== undefined) throw failure;
        if (predicate()) return;
        if (Date.now() >= deadline) {
          throw new Error(`nothing met "${what}" within ${STEP_TIMEOUT_MS}ms`);
        }
        await sleep(POLL_MS);
      }
    },
  };
}

function subscribeUpdates(client, sessionId) {
  const stream = subscribeFrames(client, "session.update", { sessionId }, (frame) => frame.update);
  return {
    get updates() {
      return stream.frames;
    },
    get failure() {
      return stream.failure;
    },
    get completed() {
      return stream.completed;
    },
    until: (predicate, what) => stream.until(predicate, what),
  };
}

function subscribeRows(client) {
  return subscribeFrames(client, "session.watch", {});
}

function changedAt(frames, from, sessionId, ok = () => true) {
  for (let at = from; at < frames.length; at += 1) {
    const frame = frames[at];
    if (frame.kind !== "changed") continue;
    if (sessionId !== undefined && frame.session.id !== sessionId) continue;
    if (!ok(frame.session)) continue;
    return at;
  }
  return undefined;
}

function changedRowOf(frames, from, sessionId, ok = () => true) {
  const at = changedAt(frames, from, sessionId, ok);
  return at === undefined ? undefined : frames[at].session;
}

function turnEnd(updates, from) {
  for (let at = from; at < updates.length; at += 1) {
    const update = updates[at];
    if (
      update.sessionUpdate === "state_update" &&
      update.state === "idle" &&
      update.stopReason !== undefined
    ) {
      return at;
    }
  }
  return undefined;
}

function runningCount(frames) {
  return frames.filter(
    (update) => update.sessionUpdate === "state_update" && update.state === "running",
  ).length;
}

async function staysQuiet(predicate, what, ms = 1000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) throw new Error(`"${what}" happened while it should not have`);
    await sleep(POLL_MS);
  }
}

async function waitFor(what, predicate) {
  const deadline = Date.now() + STEP_TIMEOUT_MS;
  for (;;) {
    const value = await predicate();
    if (value !== undefined && value !== false) return value;
    if (Date.now() >= deadline) {
      throw new Error(`nothing met "${what}" within ${STEP_TIMEOUT_MS}ms`);
    }
    await sleep(POLL_MS);
  }
}

function textOf(message) {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block?.type === "text")
    .map((block) => block.text)
    .join("");
}

function conversation(messages) {
  return messages.filter((message) => message.role !== "system");
}

function noticeShape(notice) {
  if (notice === undefined) return undefined;
  return {
    id: notice.id,
    level: notice.level,
    code: notice.code,
    sessionId: notice.sessionId,
    message: notice.message,
    durationMs: notice.durationMs,
    createdAt: notice.createdAt,
  };
}

function checkSegment(numbers, frames, reply) {

  const startsAt = frames.findIndex(
    (update) => update.sessionUpdate === "state_update" && update.state === "running",
  );
  frames = startsAt < 0 ? frames : frames.slice(startsAt);
  console.log(`segment -> ${JSON.stringify(frames)}`);

  const [headNumber, chunkNumber, messageNumber, tailNumber] = numbers;

  const head = frames[0];
  check(
    `${headNumber} 这一段的第一片是 state_update，state 是 "running"`,
    head !== undefined && head.sessionUpdate === "state_update" && head.state === "running",
    'a state_update with state "running"',
    JSON.stringify(head),
  );

  const chunks = frames.filter((update) => update.sessionUpdate === "agent_message_chunk");
  const streamed = chunks.map((update) => update.content.text).join("");
  check(
    `${chunkNumber} 至少两条 agent_message_chunk，按序拼起来与假端点的正文逐字相等`,
    chunks.length >= 2 && streamed === reply,
    `two or more agent_message_chunk joining to "${reply}"`,
    `${chunks.length} chunks joining to "${streamed}"`,
  );

  const messages = frames.filter((update) => update.sessionUpdate === "agent_message");
  const settled = messages.at(-1)?.message;
  const sameMessageId =
    settled !== undefined &&
    chunks.length > 0 &&
    chunks.every((item) => item.messageId === settled.id);
  check(
    `${messageNumber} 至少一条 agent_message，最后一条是定稿那一条：message.id 与那些片相同，正文等于同一串，status 是 completed`,
    settled !== undefined &&
      sameMessageId &&
      textOf(settled) === reply &&
      settled.status === "completed",
    `one or more agent_message ending with the settled one carrying "${reply}" and status "completed"`,
    `${messages.length} agent_message, sameMessageId=${sameMessageId}, last=${JSON.stringify(settled)}`,
  );

  const tail = frames[frames.length - 1];
  check(
    `${tailNumber} 这一段最后一片是 state_update，state 是 "idle"，stopReason 是 "end_turn"`,
    tail !== undefined &&
      tail.sessionUpdate === "state_update" &&
      tail.state === "idle" &&
      tail.stopReason === "end_turn",
    'a state_update with state "idle" and stopReason "end_turn"',
    JSON.stringify(tail),
  );
}

let fake;
let host;
let hostB;
let hostC;
let hostD;
let hostE;
let hostF;
let hostG;
let hostH;
let hostI;
let hostJ;
let hostK;

let hostM;
let hostN;

let hostO;
let hostO2;
let hostP;

let hostQ;
let hostR;

let hostS;
let titleFake;
let assetFake;
let stateFake;
let noticeFake;
let guardFake;
let inboxFake;
let levelsFake;

let wholeFake;

let hostT;

try {

  await resetDatabase();

  fake = await startFake({ port: 0, reply: { content: REPLY } });
  console.log(`fake endpoint ${fake.url}`);

  seedHostConfig(fake.url);

  host = startHost(fake.url);
  const url = await host.url;
  console.log(`host ${url}`);

  const wsClient = wsClientOf(url);
  stops.push(() => wsClient.close());
  const client = createTRPCClient({ links: [wsLink({ client: wsClient })] });

  const listed = await client["workspace.list"].query();
  check(
    "1 workspace.list 交回一份空表",
    Array.isArray(listed) && listed.length === 0,
    "[]",
    JSON.stringify(listed),
  );

  await mkdir(PROJECT_DIR, { recursive: true });
  const ensured = await client["workspace.ensure"].mutate({ cwd: PROJECT_DIR });
  check(
    "2.1 workspace.ensure 交回一行，cwd 是那个绝对路径",
    ensured.workspace.cwd === PROJECT_DIR,
    `cwd "${PROJECT_DIR}"`,
    `cwd "${ensured.workspace.cwd}"`,
  );

  const created = await client["session.create"].mutate({ workspaceId: ensured.workspace.id });
  const session = created.session;
  console.log(`session.create -> ${JSON.stringify(session)}`);
  check(
    "2.2 session.create 交回一行，nameSource 是 default，挂在那个项目下",
    session.nameSource === "default" && session.workspaceId === ensured.workspace.id,
    `nameSource "default" and workspaceId "${ensured.workspace.id}"`,
    `nameSource "${session.nameSource}" and workspaceId "${session.workspaceId}"`,
  );

  const ghostId = "00000000-0000-4000-8000-000000000000";

  const dead = await failureOf(() =>
    client["session.push"].mutate({ sessionId: session.id, content: "说一句话" }),
  );
  const deadData = dead?.data ?? {};
  check(
    '3.1 session.push 指一段没唤醒的会话被拒，hostCategory "not-found"、hostCode "session-missing"，句子里带那段会话的 id',
    dead !== undefined &&
      deadData.hostCategory === "not-found" &&
      deadData.hostCode === "session-missing" &&
      typeof dead.message === "string" &&
      dead.message.includes(session.id),
    `hostCategory "not-found", hostCode "session-missing", message containing "${session.id}"`,
    dead === undefined
      ? "no error, the delivery went through"
      : `hostCategory ${JSON.stringify(deadData.hostCategory)} hostCode ${JSON.stringify(deadData.hostCode)} message ${JSON.stringify(dead.message)}`,
  );

  const ghost = await failureOf(() =>
    client["session.push"].mutate({ sessionId: ghostId, content: "说一句话" }),
  );
  const ghostData = ghost?.data ?? {};
  check(
    '3.2 session.push 指一段不存在的会话被拒，同样是 hostCategory "not-found"、hostCode "session-missing"',
    ghost !== undefined &&
      ghostData.hostCategory === "not-found" &&
      ghostData.hostCode === "session-missing" &&
      typeof ghost.message === "string" &&
      ghost.message.includes(ghostId),
    `hostCategory "not-found", hostCode "session-missing", message containing "${ghostId}"`,
    ghost === undefined
      ? "no error, the delivery went through"
      : `hostCategory ${JSON.stringify(ghostData.hostCategory)} hostCode ${JSON.stringify(ghostData.hostCode)} message ${JSON.stringify(ghost.message)}`,
  );

  const ghostWake = await failureOf(() => client["session.wake"].mutate({ sessionId: ghostId }));
  const ghostWakeData = ghostWake?.data ?? {};
  check(
    "3.3 session.wake 唤一段不存在的会话被拒：行不在就没有执行体可造",
    ghostWake !== undefined &&
      ghostWakeData.hostCategory === "not-found" &&
      ghostWakeData.hostCode === "session-missing" &&
      typeof ghostWake.message === "string" &&
      ghostWake.message.includes(ghostId),
    `hostCategory "not-found", hostCode "session-missing", message containing "${ghostId}"`,
    ghostWake === undefined
      ? "no error, an executor was created for it"
      : `hostCategory ${JSON.stringify(ghostWakeData.hostCategory)} hostCode ${JSON.stringify(ghostWakeData.hostCode)} message ${JSON.stringify(ghostWake.message)}`,
  );

  const woke = await client["session.wake"].mutate({ sessionId: session.id });
  const wokeAgain = await client["session.wake"].mutate({ sessionId: session.id });
  check(
    "4.1 session.wake 交回 { sessionId, alive: true }，叫第二次也一样（幂等，不重建执行体）",
    woke.sessionId === session.id &&
      woke.alive === true &&
      wokeAgain.sessionId === session.id &&
      wokeAgain.alive === true,
    `{ sessionId: "${session.id}", alive: true } twice`,
    `${JSON.stringify(woke)} then ${JSON.stringify(wokeAgain)}`,
  );

  const stream = subscribeUpdates(client, session.id);

  const turnFrames = () =>
    stream.updates.filter((update) => update.sessionUpdate !== "user_message");

  await stream.until(() => stream.updates.length > 0, "the snapshot frame");
  await client["session.push"].mutate({ sessionId: session.id, content: "说一句话" });
  await stream.until(() => turnEnd(turnFrames(), 0) !== undefined, "the first turn to end");

  const snapshot = stream.updates[0];
  check(
    '4.2 订阅挂上来先给一片快照：state_update，state 是 "idle" / "pending" / "running" 之一，不带结束原因',
    snapshot !== undefined &&
      snapshot.sessionUpdate === "state_update" &&
      (snapshot.state === "idle" || snapshot.state === "pending" || snapshot.state === "running") &&
      snapshot.stopReason === undefined,
    'a snapshot state_update with state "idle", "pending" or "running" and no stopReason',
    JSON.stringify(snapshot),
  );

  const firstEnd = turnEnd(turnFrames(), 0);
  checkSegment(["4.3", "4.4", "4.5", "4.6"], turnFrames().slice(1, firstEnd + 1), REPLY);

  await client["session.push"].mutate({ sessionId: session.id, content: "再说一句" });
  await stream.until(
    () => turnEnd(turnFrames(), firstEnd + 1) !== undefined,
    "the second turn to end",
  );

  const beforeSecond = turnFrames()[firstEnd];

  const secondHead = turnFrames().slice(firstEnd + 1);
  check(
    "5.1 第二段紧接在上一段收尾之后：前一条是 idle，这一段先落一片 pending（投进去那一句还没被取走），紧接着 running —— 轮与轮之间的边界就在这一对",
    beforeSecond !== undefined &&
      beforeSecond.sessionUpdate === "state_update" &&
      beforeSecond.state === "idle" &&
      secondHead[0]?.sessionUpdate === "state_update" &&
      secondHead[0].state === "pending" &&
      secondHead[1]?.sessionUpdate === "state_update" &&
      secondHead[1].state === "running",
    "idle, then pending, then running",
    `${JSON.stringify(beforeSecond)} then ${JSON.stringify(secondHead.slice(0, 2))}`,
  );

  const secondEnd = turnEnd(turnFrames(), firstEnd + 1);
  checkSegment(
    ["5.2", "5.3", "5.4", "5.5"],
    turnFrames().slice(firstEnd + 1, secondEnd + 1),
    REPLY,
  );

  check(
    "5.6 同一条订阅从第一段挂到第二段收尾都没有收尾、也没有报错：流是常开的",
    stream.completed === false && stream.failure === undefined,
    "the subscription is still open with no error",
    `completed=${stream.completed} failure=${describe(stream.failure)}`,
  );

  check(
    "5.7 假端点收到两次请求：两句各跑了一轮，被拒的那一次没有留下排队条目",
    fake.requests.length === 2,
    "two requests",
    `${fake.requests.length} requests`,
  );

  const dirA = resolve(DATA_ROOT, "proj-a");
  const dirB = resolve(DATA_ROOT, "proj-b");
  await mkdir(dirA, { recursive: true });
  await mkdir(dirB, { recursive: true });

  const bornA = await client["workspace.ensure"].mutate({ cwd: dirA });
  const bornB = await client["workspace.ensure"].mutate({ cwd: dirB });
  const before = await client["workspace.list"].query();
  console.log(`workspace.list (host A) -> ${JSON.stringify(before)}`);

  const atA = before.findIndex((row) => row.cwd === dirA);
  const atB = before.findIndex((row) => row.cwd === dirB);
  check(
    "6.1 认两个目录各建一行，两行都在列表里，id 不相同",
    atA >= 0 && atB >= 0 && bornA.workspace.id !== bornB.workspace.id,
    `both rows listed with distinct ids`,
    `proj-a at ${atA}, proj-b at ${atB}, ids ${bornA.workspace.id} / ${bornB.workspace.id}`,
  );

  await stopHost(host);
  console.log(`host A stopped (data root ${DATA_ROOT})`);

  hostB = startHost(fake.url);
  const urlB = await hostB.url;
  console.log(`host B ${urlB} (same data root)`);

  const wsClientB = wsClientOf(urlB);
  stops.push(() => wsClientB.close());
  const clientB = createTRPCClient({ links: [wsLink({ client: wsClientB })] });

  const after = await clientB["workspace.list"].query();
  console.log(`workspace.list (host B) -> ${JSON.stringify(after)}`);
  check(
    "6.2 换了宿主进程，workspace.list 还是那几行",
    after.length === before.length,
    `${before.length} rows`,
    `${after.length} rows: ${JSON.stringify(after)}`,
  );

  check(
    "6.3 顺序与重启前逐行一致，id 一个不差",
    JSON.stringify(after) === JSON.stringify(before),
    JSON.stringify(before),
    JSON.stringify(after),
  );

  const again = await clientB["workspace.ensure"].mutate({ cwd: dirA });
  const afterEnsure = await clientB["workspace.list"].query();
  check(
    "6.4 重启之后再认一次 proj-a，交回原来那个 id，列表没有多出一行",
    again.workspace.id === bornA.workspace.id && afterEnsure.length === before.length,
    `id ${bornA.workspace.id} and ${before.length} rows`,
    `id ${again.workspace.id} and ${afterEnsure.length} rows`,
  );

  const seventh = await clientB["session.create"].mutate({ workspaceId: ensured.workspace.id });
  const seventhId = seventh.session.id;
  await clientB["session.wake"].mutate({ sessionId: seventhId });
  const seventhStream = subscribeUpdates(clientB, seventhId);
  await seventhStream.until(
    () => seventhStream.updates.length > 0,
    "the snapshot frame of the seventh session",
  );

  const KEY = "vslice-idempotency-key";
  const SENTENCE = "落库这一句";
  const sent = await clientB["session.push"].mutate({
    sessionId: seventhId,
    content: SENTENCE,
    idempotencyKey: KEY,
  });
  console.log(`session.push -> ${JSON.stringify(sent)}`);
  check(
    "7.1 session.push 交回这条用户消息的 messageId",
    typeof sent.messageId === "string" && sent.messageId.length > 0,
    "a non-empty messageId",
    JSON.stringify(sent),
  );

  await seventhStream.until(
    () => turnEnd(seventhStream.updates, 0) !== undefined,
    "the seventh turn to end",
  );

  const userAt = seventhStream.updates.findIndex(
    (update) => update.sessionUpdate === "user_message",
  );
  const said = userAt < 0 ? undefined : seventhStream.updates[userAt];
  const chunkAt = seventhStream.updates.findIndex(
    (update) => update.sessionUpdate === "agent_message_chunk",
  );
  check(
    "7.2 订阅上收到一条 user_message，载荷那条消息的 id 与投递交回的那个相同",
    said !== undefined && said.message.id === sent.messageId,
    `one user_message carrying the message with id "${sent.messageId}"`,
    `${JSON.stringify(said)}`,
  );
  check(
    "7.3 那条 user_message 的正文就是那一句话（这一笔只有文本块）",
    said !== undefined && textOf(said.message) === SENTENCE,
    `one message carrying "${SENTENCE}"`,
    JSON.stringify(said?.message?.content),
  );
  check(
    "7.4 那条 user_message 在第一条 agent_message_chunk 之前",
    userAt >= 0 && chunkAt >= 0 && userAt < chunkAt,
    "the user_message before the first chunk",
    `user_message at ${userAt}, first chunk at ${chunkAt}`,
  );

  const history = await clientB["session.history"].query({ sessionId: seventhId });
  console.log(`session.history -> ${JSON.stringify(history.messages)}`);
  const saidSoFar = conversation(history.messages);
  const asked = saidSoFar[0];
  const answered = saidSoFar[1];
  check(
    "7.5 history 至少两条：第一条是用户说的那句话，第二条是假端点的回复",
    saidSoFar.length >= 2 &&
      asked !== undefined &&
      asked.role === "user" &&
      textOf(asked) === SENTENCE &&
      answered !== undefined &&
      answered.role === "assistant" &&
      textOf(answered) === REPLY,
    `two or more messages: a user one with "${SENTENCE}" then an assistant one with "${REPLY}"`,
    `${saidSoFar.length} messages: ${JSON.stringify(saidSoFar)}`,
  );

  const requestsBefore = fake.requests.length;
  const runningBefore = runningCount(seventhStream.updates);
  const repeated = await clientB["session.push"].mutate({
    sessionId: seventhId,
    content: SENTENCE,
    idempotencyKey: KEY,
  });
  console.log(`session.push (same key) -> ${JSON.stringify(repeated)}`);
  check(
    "7.6 同一把幂等键重投同一句话，交回同一个 messageId",
    repeated.messageId === sent.messageId,
    `messageId "${sent.messageId}"`,
    `messageId "${repeated.messageId}"`,
  );

  await staysQuiet(
    () => runningCount(seventhStream.updates) > runningBefore,
    "a new turn after the repeated delivery",
  );
  const historyAfter = await clientB["session.history"].query({ sessionId: seventhId });
  check(
    "7.7 重投之后 history 的条数不变",
    historyAfter.messages.length === history.messages.length,
    `${history.messages.length} messages`,
    `${historyAfter.messages.length} messages`,
  );
  check(
    "7.8 重投没有让假端点多收一次请求：那一句没有第二次入队",
    fake.requests.length === requestsBefore,
    `${requestsBefore} requests`,
    `${fake.requests.length} requests`,
  );

  const different = await failureOf(() =>
    clientB["session.push"].mutate({
      sessionId: seventhId,
      content: "同一把键换了一句话",
      idempotencyKey: KEY,
    }),
  );
  const differentData = different?.data ?? {};
  check(
    '7.9 同一把幂等键换了内容被拒，hostCategory "invalid-params"、hostCode "idempotency-key-mismatch"',
    different !== undefined &&
      differentData.hostCategory === "invalid-params" &&
      differentData.hostCode === "idempotency-key-mismatch",
    `hostCategory "invalid-params", hostCode "idempotency-key-mismatch"`,
    different === undefined
      ? "no error, the delivery went through"
      : `hostCategory ${JSON.stringify(differentData.hostCategory)} hostCode ${JSON.stringify(differentData.hostCode)} message ${JSON.stringify(different.message)}`,
  );

  const eighth = await clientB["session.create"].mutate({ workspaceId: ensured.workspace.id });
  const eighthId = eighth.session.id;
  await clientB["session.wake"].mutate({ sessionId: eighthId });
  const eighthStream = subscribeUpdates(clientB, eighthId);
  await eighthStream.until(
    () => eighthStream.updates.length > 0,
    "the snapshot frame of the eighth session",
  );

  const FIRST = "第八段第一句";
  const RUNNING = "第八段第二句";
  const WAITING = "第八段第三句";

  await clientB["session.push"].mutate({ sessionId: eighthId, content: FIRST });
  await eighthStream.until(
    () => turnEnd(eighthStream.updates, 0) !== undefined,
    "the first turn of the eighth session",
  );

  fake.hold(true);
  await clientB["session.push"].mutate({ sessionId: eighthId, content: RUNNING });
  await eighthStream.until(
    () => runningCount(eighthStream.updates) > 1,
    "the second turn to start",
  );
  await clientB["session.push"].mutate({ sessionId: eighthId, content: WAITING });
  const runningBeforeKill = runningCount(eighthStream.updates);
  await sleep(300);
  check(
    "8.1 关宿主之前：第二句那一轮卡在端点那里没跑完，第三句因此压在队列里没被取走（这 300ms 里没有第三轮开跑）",
    runningBeforeKill === 2 && runningCount(eighthStream.updates) === 2,
    "two started turns, the second one still running",
    `running=${runningBeforeKill} then running=${runningCount(eighthStream.updates)}`,
  );

  await stopHostHard(hostB);
  console.log(`host B stopped (the second turn never came back: the endpoint was holding it)`);

  hostC = startHost(fake.url);
  const urlC = await hostC.url;
  console.log(`host C ${urlC} (same data root)`);

  const wsClientC = wsClientOf(urlC);
  stops.push(() => wsClientC.close());
  const clientC = createTRPCClient({ links: [wsLink({ client: wsClientC })] });

  const kept = await clientC["session.history"].query({ sessionId: eighthId });
  console.log(`session.history (host C, before wake) -> ${JSON.stringify(kept.messages)}`);
  const keptTexts = kept.messages.map(textOf);

  const inFlightAtStop = runningBeforeKill === 2;

  const promptNote = kept.messages[0];
  const memoryNote = kept.messages[1];
  const settledAbort = kept.messages[6];
  check(
    "8.2 重启之后还没唤醒：历史交出七条（头两条是建会话那一刻落库的两条 system 消息 —— 助手定义里那几条提示词、再加那一条 hidden 的记忆消息；余下五条 = 第一问、第一答、还在跑的第二问、压着没取走的第三问 ＋ 停机那一刻在途那一轮落成的 abort），正文逐字相等",
    kept.messages.length === (inFlightAtStop ? 7 : 6) &&
      promptNote?.role === "system" &&
      promptNote?.hidden === undefined &&
      promptNote?.source?.kind === "system" &&
      promptNote?.source?.label === "助手定义" &&
      memoryNote?.role === "system" &&
      memoryNote?.hidden === true &&
      memoryNote?.source?.kind === "system" &&
      memoryNote?.source?.label === "记忆" &&
      kept.messages[2]?.role === "user" &&
      keptTexts[2] === FIRST &&
      kept.messages[3]?.role === "assistant" &&
      keptTexts[3] === REPLY &&
      kept.messages[4]?.role === "user" &&
      keptTexts[4] === RUNNING &&
      kept.messages[5]?.role === "user" &&
      keptTexts[5] === WAITING &&
      (!inFlightAtStop || (settledAbort?.role === "assistant" && textOf(settledAbort) === "")),
    inFlightAtStop
      ? `seven messages: the definition's prompt note then the hidden memory note, then "${FIRST}", "${REPLY}", "${RUNNING}", "${WAITING}", then the empty assistant the aborted in-flight turn landed as`
      : `six messages: the definition's prompt note then the hidden memory note, then "${FIRST}", "${REPLY}", "${RUNNING}", "${WAITING}"`,
    `${kept.messages.length} messages: ${JSON.stringify(kept.messages)}`,
  );

  const requestsBeforeWake = fake.requests.length;
  await clientC["session.wake"].mutate({ sessionId: eighthId });
  const restoredStream = subscribeUpdates(clientC, eighthId);
  await restoredStream.until(
    () => restoredStream.updates.length > 0,
    "the snapshot frame of the restored session",
  );

  const restoredSnapshot = restoredStream.updates[0];
  check(
    '8.3 唤醒之后先给一片快照，state 是 "running"：队列里那一句已经开跑，不是停在收工上',
    restoredSnapshot?.sessionUpdate === "state_update" &&
      restoredSnapshot.state === "running" &&
      restoredSnapshot.stopReason === undefined,
    'a snapshot state_update with state "running" and no stopReason',
    JSON.stringify(restoredSnapshot),
  );

  await restoredStream.until(
    () => fake.requests.length > requestsBeforeWake,
    "the endpoint to take the request of the restored turn",
  );
  fake.hold(false);
  await restoredStream.until(
    () => turnEnd(restoredStream.updates, 0) !== undefined,
    "the restored turn to end",
  );

  const restoredEnd = turnEnd(restoredStream.updates, 0);
  checkSegment(
    ["8.4", "8.5", "8.6", "8.7"],
    restoredStream.updates.slice(0, restoredEnd + 1),
    REPLY,
  );

  const afterRestore = await clientC["session.history"].query({ sessionId: eighthId });
  console.log(
    `session.history (host C, after the restored turn) -> ${JSON.stringify(afterRestore.messages)}`,
  );
  const saidAfterRestore = conversation(afterRestore.messages);
  const last = saidAfterRestore.at(-1);
  check(
    "8.8 历史比第 8.2 步多一条，末条是那一问的回话（那一问自己那一行在投递那一刻就落了库，因此只多一条）",
    saidAfterRestore.length === conversation(kept.messages).length + 1 &&
      last !== undefined &&
      last.role === "assistant" &&
      textOf(last) === REPLY,
    `${conversation(kept.messages).length + 1} messages ending with an assistant one carrying "${REPLY}"`,
    `${saidAfterRestore.length} messages ending with ${JSON.stringify(last)}`,
  );

  const waitingAsked = saidAfterRestore.filter(
    (message) => message.role === "user" && textOf(message) === WAITING,
  );
  check(
    "8.9 没有重复的 user 消息：第三句在历史里只出现一次",
    waitingAsked.length === 1,
    `one user message carrying "${WAITING}"`,
    `${waitingAsked.length} user messages carrying "${WAITING}"`,
  );

  const sentBody = fake.requests.at(-1)?.body?.messages ?? [];
  const askedTwice = sentBody.filter(
    (message) => message.role === "user" && message.content === WAITING,
  );
  check(
    "8.10 那一轮只向端点请求了一次，请求体里第三句也只出现一次：同一句话没有跑两遍",
    fake.requests.length === requestsBeforeWake + 1 && askedTwice.length === 1,
    `one new request carrying "${WAITING}" once`,
    `${fake.requests.length - requestsBeforeWake} new requests, ${askedTwice.length} occurrences in the last body`,
  );

  const ninth = await clientC["session.create"].mutate({ workspaceId: ensured.workspace.id });
  const ninthId = ninth.session.id;

  const listedBefore = await clientC["session.list"].query({ workspaceId: ensured.workspace.id });
  const viewBefore = listedBefore.sessions.find((view) => view.id === ninthId);
  check(
    "9.1 刚建好的会话在 session.list 里，alive 是 false（还没唤醒），行那几格与建行那一次相同",
    viewBefore !== undefined &&
      viewBefore.alive === false &&
      viewBefore.name === ninth.session.name &&
      viewBefore.workspaceId === ensured.workspace.id,
    `one session in the list with alive false, name "${ninth.session.name}" and workspaceId "${ensured.workspace.id}"`,
    JSON.stringify(viewBefore),
  );

  const listedEverywhere = await clientC["session.list"].query({});
  check(
    "9.2 不给 workspaceId 时这一条是全仓的那一份，它里面也有这一段",
    listedEverywhere.sessions.some((view) => view.id === ninthId),
    `a list containing session "${ninthId}"`,
    `${listedEverywhere.sessions.length} sessions: ${JSON.stringify(listedEverywhere.sessions.map((view) => view.id))}`,
  );

  await clientC["session.wake"].mutate({ sessionId: ninthId });
  const listedAfterWake = await clientC["session.list"].query({
    workspaceId: ensured.workspace.id,
  });
  const viewAfterWake = listedAfterWake.sessions.find((view) => view.id === ninthId);
  check(
    "9.3 唤醒之后再列，同一段会话的 alive 是 true",
    viewAfterWake !== undefined && viewAfterWake.alive === true,
    "the same session with alive true",
    JSON.stringify(viewAfterWake),
  );

  const ninthStream = subscribeUpdates(clientC, ninthId);
  await ninthStream.until(
    () => ninthStream.updates.length > 0,
    "the snapshot frame of the ninth session",
  );

  const CANCELLED = "第九段被取消的那一句";
  const AFTER_CANCEL = "第九段取消之后再投的一句";
  const requestsBeforeCancel = fake.requests.length;

  fake.hold(true);
  await clientC["session.push"].mutate({ sessionId: ninthId, content: CANCELLED });
  await ninthStream.until(
    () => fake.requests.length > requestsBeforeCancel && runningCount(ninthStream.updates) > 0,
    "the cancelled turn to start and reach the endpoint",
  );

  const cancelled = await clientC["session.cancel"].mutate({ sessionId: ninthId });
  check(
    "9.4 session.cancel 交回 { ok: true }",
    cancelled.ok === true,
    "{ ok: true }",
    JSON.stringify(cancelled),
  );

  await ninthStream.until(
    () => turnEnd(ninthStream.updates, 0) !== undefined,
    "the cancelled turn to end",
  );
  const cancelEnd = turnEnd(ninthStream.updates, 0);
  const cancelTail = ninthStream.updates[cancelEnd];
  check(
    '9.5 取消的收尾是这一段最后一片：state_update，state 是 "idle"，stopReason 是 "cancelled"',
    cancelEnd === ninthStream.updates.length - 1 &&
      cancelTail !== undefined &&
      cancelTail.sessionUpdate === "state_update" &&
      cancelTail.state === "idle" &&
      cancelTail.stopReason === "cancelled",
    'a last state_update with state "idle" and stopReason "cancelled"',
    `the tail at ${cancelEnd} of ${ninthStream.updates.length}: ${JSON.stringify(cancelTail)}`,
  );
  const beforeCancelTail = ninthStream.updates.slice(0, cancelEnd);
  check(
    '9.6 前面那几片照旧：快照、那一句 user_message、开跑那一片 running 都在收尾之前；全程没有 stopReason "error"',
    beforeCancelTail.some(
      (update) => update.sessionUpdate === "state_update" && update.state === "running",
    ) &&
      beforeCancelTail.some((update) => update.sessionUpdate === "user_message") &&
      !ninthStream.updates.some((update) => update.stopReason === "error"),
    'a snapshot, one user_message and one running before the tail, and no stopReason "error" anywhere',
    JSON.stringify(ninthStream.updates),
  );

  const abortedFrame = beforeCancelTail
    .filter((update) => update.sessionUpdate === "agent_message")
    .at(-1);
  check(
    '9.6.1 被中止那条 assistant 的整条帧上 message.status 是 "abort"',
    abortedFrame !== undefined &&
      abortedFrame.message.role === "assistant" &&
      abortedFrame.message.status === "abort",
    'an agent_message whose message.status is "abort"',
    JSON.stringify(abortedFrame?.message),
  );

  await sleep(100);
  fake.hold(false);

  await clientC["session.continue"].mutate({ sessionId: ninthId });
  await clientC["session.push"].mutate({ sessionId: ninthId, content: AFTER_CANCEL });

  const afterCancel = () =>
    ninthStream.updates
      .slice(cancelEnd + 1)
      .filter(
        (update) => update.sessionUpdate !== "user_message" && update.sessionUpdate !== "_paused",
      );
  await ninthStream.until(
    () => turnEnd(afterCancel(), 0) !== undefined,
    "the turn after the cancel to end",
  );
  checkSegment(
    ["9.7", "9.8", "9.9", "9.10"],
    afterCancel().slice(0, turnEnd(afterCancel(), 0) + 1),
    REPLY,
  );

  const closed = await clientC["session.close"].mutate({ sessionId: ninthId });
  const closedAgain = await clientC["session.close"].mutate({ sessionId: ninthId });
  check(
    "9.11 session.close 交回被关掉那一段的 sessionId（不是空对象），关第二次一样",
    closed.sessionId === ninthId && closedAgain.sessionId === ninthId,
    `sessionId "${ninthId}" twice`,
    `${JSON.stringify(closed)} then ${JSON.stringify(closedAgain)}`,
  );

  const listedClosed = await clientC["session.list"].query({ workspaceId: ensured.workspace.id });
  const viewClosed = listedClosed.sessions.find((view) => view.id === ninthId);
  check(
    "9.12 关掉之后这一段还在列表里，alive 是 false：行留着，活物没了",
    viewClosed !== undefined && viewClosed.alive === false,
    "the session still listed with alive false",
    JSON.stringify(viewClosed),
  );

  const pushedAfterClose = await failureOf(() =>
    clientC["session.push"].mutate({ sessionId: ninthId, content: "关掉之后再说一句" }),
  );
  const closedPushData = pushedAfterClose?.data ?? {};
  check(
    '9.13 关掉之后 session.push 被拒：hostCategory "not-found"、hostCode "session-missing"，投递不复活会话',
    pushedAfterClose !== undefined &&
      closedPushData.hostCategory === "not-found" &&
      closedPushData.hostCode === "session-missing",
    `hostCategory "not-found", hostCode "session-missing"`,
    pushedAfterClose === undefined
      ? "no error, the delivery went through"
      : `hostCategory ${JSON.stringify(closedPushData.hostCategory)} hostCode ${JSON.stringify(closedPushData.hostCode)} message ${JSON.stringify(pushedAfterClose.message)}`,
  );

  const closedHistory = await clientC["session.history"].query({ sessionId: ninthId });
  console.log(`session.history (closed session) -> ${JSON.stringify(closedHistory.messages)}`);
  const closedSayings = closedHistory.messages.map((message) => ({
    role: message.role,
    text: textOf(message),
  }));
  const cancelledAt = closedSayings.findIndex(
    (saying) => saying.role === "user" && saying.text === CANCELLED,
  );
  check(
    "9.14 关掉之后 session.history 照样读得到：取消那一句与它后面那条 assistant 都在（请求卡在端点上，正文是空串）",
    cancelledAt >= 0 &&
      closedSayings[cancelledAt + 1]?.role === "assistant" &&
      closedSayings[cancelledAt + 1]?.text === "",
    `a user message "${CANCELLED}" followed by an assistant message with no text`,
    JSON.stringify(closedSayings),
  );
  const afterCancelAt = closedSayings.findIndex(
    (saying) => saying.role === "user" && saying.text === AFTER_CANCEL,
  );
  check(
    "9.15 取消之后再投的那一句与它的回话也在历史里",
    afterCancelAt >= 0 &&
      closedSayings[afterCancelAt + 1]?.role === "assistant" &&
      closedSayings[afterCancelAt + 1]?.text === REPLY,
    `a user message "${AFTER_CANCEL}" followed by an assistant message carrying "${REPLY}"`,
    JSON.stringify(closedSayings),
  );

  const closedGhost = await clientC["session.close"].mutate({ sessionId: ghostId });
  const closedGhostAgain = await clientC["session.close"].mutate({ sessionId: ghostId });
  check(
    "9.16 session.close 一段不存在的会话也回收到的那个 sessionId：幂等",
    closedGhost.sessionId === ghostId && closedGhostAgain.sessionId === ghostId,
    `sessionId "${ghostId}" twice`,
    `${JSON.stringify(closedGhost)} then ${JSON.stringify(closedGhostAgain)}`,
  );

  const resumed = await clientC["session.resume"].mutate({ sessionId: ninthId });
  const listedResumed = await clientC["session.list"].query({ workspaceId: ensured.workspace.id });
  const viewResumed = listedResumed.sessions.find((view) => view.id === ninthId);
  check(
    "9.17 session.resume 接上刚关掉的那一段：交回同一个 sessionId，列表里它又活着了",
    resumed.sessionId === ninthId && viewResumed !== undefined && viewResumed.alive === true,
    `sessionId "${ninthId}" with alive true`,
    `${JSON.stringify(resumed)} with ${JSON.stringify(viewResumed)}`,
  );

  const resumedGhost = await failureOf(() =>
    clientC["session.resume"].mutate({ sessionId: ghostId }),
  );
  const resumedGhostData = resumedGhost?.data ?? {};
  check(
    '9.18 session.resume 指一段不存在的会话被拒：hostCategory "not-found"、hostCode "session-missing"',
    resumedGhost !== undefined &&
      resumedGhostData.hostCategory === "not-found" &&
      resumedGhostData.hostCode === "session-missing",
    `hostCategory "not-found", hostCode "session-missing"`,
    resumedGhost === undefined
      ? "no error, a session was created for it"
      : `hostCategory ${JSON.stringify(resumedGhostData.hostCategory)} hostCode ${JSON.stringify(resumedGhostData.hostCode)} message ${JSON.stringify(resumedGhost.message)}`,
  );

  await rm(MODEL_ROOT, { recursive: true, force: true });
  await writeModelRoot(fake.url, { defaultModel: MODEL_A, agentModelId: MODEL_B });

  hostD = startHost(fake.url, MODEL_ROOT);
  const urlD = await hostD.url;
  console.log(`host D ${urlD} (data root ${MODEL_ROOT})`);

  const wsClientD = wsClientOf(urlD, MODEL_ROOT);
  stops.push(() => wsClientD.close());
  const clientD = createTRPCClient({ links: [wsLink({ client: wsClientD })] });

  const modelProject = resolve(MODEL_ROOT, "proj");
  await mkdir(modelProject, { recursive: true });
  const projectD = await clientD["workspace.ensure"].mutate({ cwd: modelProject });

  const plain = await clientD["session.create"].mutate({ workspaceId: projectD.workspace.id });
  console.log(`session.create (no agentId) -> ${JSON.stringify(plain.session)}`);
  check(
    `10.1 不带 agentId：行上的 modelId 是配置里的 defaultModel "${MODEL_A}"`,
    plain.session.modelId === MODEL_A,
    `modelId "${MODEL_A}"`,
    `modelId ${JSON.stringify(plain.session.modelId)}`,
  );

  const bound = await clientD["session.create"].mutate({
    workspaceId: projectD.workspace.id,
    agentId: "agent-a",
  });
  console.log(`session.create (agentId "agent-a") -> ${JSON.stringify(bound.session)}`);
  check(
    `10.2 带 agentId "agent-a"：行上的 modelId 是定义里的 "${MODEL_B}"（不是 defaultModel），agentId 也是它`,
    bound.session.modelId === MODEL_B && bound.session.agentId === "agent-a",
    `modelId "${MODEL_B}" and agentId "agent-a"`,
    `modelId ${JSON.stringify(bound.session.modelId)} and agentId ${JSON.stringify(bound.session.agentId)}`,
  );

  const rowsBefore = await clientD["session.list"].query({ workspaceId: projectD.workspace.id });
  const noAgent = await failureOf(() =>
    clientD["session.create"].mutate({
      workspaceId: projectD.workspace.id,
      agentId: "agent-missing",
    }),
  );
  const noAgentData = noAgent?.data ?? {};
  const rowsAfter = await clientD["session.list"].query({ workspaceId: projectD.workspace.id });
  check(
    '10.3 带一个不存在的 agentId 被拒：hostCategory "invalid-params"、hostCode "agent-missing"，session.list 的行数没有增加（没落半成品）',
    noAgent !== undefined &&
      noAgentData.hostCategory === "invalid-params" &&
      noAgentData.hostCode === "agent-missing" &&
      rowsBefore.sessions.length === 2 &&
      rowsAfter.sessions.length === rowsBefore.sessions.length,
    `hostCategory "invalid-params", hostCode "agent-missing" and 2 rows`,
    noAgent === undefined
      ? "no error, the session was created"
      : `hostCategory ${JSON.stringify(noAgentData.hostCategory)} hostCode ${JSON.stringify(noAgentData.hostCode)} and ${rowsAfter.sessions.length} rows`,
  );

  await writeModelRoot(fake.url, { defaultModel: null, agentModelId: null });
  await stopHost(hostD);
  console.log(
    "host D stopped (same data root, now without defaultModel and without the agent's modelId)",
  );

  hostE = startHost(undefined, MODEL_ROOT);
  const urlE = await hostE.url;
  console.log(`host E ${urlE} (same data root, no model in the environment)`);

  const wsClientE = wsClientOf(urlE, MODEL_ROOT);
  stops.push(() => wsClientE.close());
  const clientE = createTRPCClient({ links: [wsLink({ client: wsClientE })] });

  const projectE = await clientE["workspace.ensure"].mutate({ cwd: modelProject });
  const unresolved = await failureOf(() =>
    clientE["session.create"].mutate({ workspaceId: projectE.workspace.id, agentId: "agent-a" }),
  );
  const unresolvedData = unresolved?.data ?? {};
  const unresolvedSentence = unresolved?.message ?? "";
  check(
    '10.4 定义与全局默认都没有模型时 session.create 被拒：hostCategory "invalid-params"、hostCode "model-missing"，句子点名缺的是哪一级',
    unresolved !== undefined &&
      unresolvedData.hostCategory === "invalid-params" &&
      unresolvedData.hostCode === "model-missing" &&
      unresolvedSentence.includes("助手「agent-a」上也没有 modelId") &&
      unresolvedSentence.includes("没有 defaultModel"),
    'a rejected create with hostCode "model-missing" and a sentence naming the agent and the defaultModel',
    unresolved === undefined
      ? "no error, the session was created"
      : `hostCategory ${JSON.stringify(unresolvedData.hostCategory)} hostCode ${JSON.stringify(unresolvedData.hostCode)} message ${JSON.stringify(unresolvedSentence)}`,
  );

  const requestsBeforeTenth = fake.requests.length;
  const wokeBound = await clientE["session.wake"].mutate({ sessionId: bound.session.id });
  const tenthStream = subscribeUpdates(clientE, bound.session.id);
  await tenthStream.until(
    () => tenthStream.updates.length > 0,
    "the snapshot frame of the tenth session",
  );

  await clientE["session.rename"].mutate({ sessionId: bound.session.id, name: "第十段的那一段" });
  await clientE["session.push"].mutate({ sessionId: bound.session.id, content: "第十段的一句话" });
  await tenthStream.until(
    () => turnEnd(tenthStream.updates, 0) !== undefined,
    "the tenth turn to end",
  );
  const tenthEnd = turnEnd(tenthStream.updates, 0);
  const tenthTail = tenthStream.updates[tenthEnd];
  check(
    "10.5 唤醒之后投一句，收尾是 idle 且 stopReason 是 end_turn，假端点只多收了一次请求：这一轮只可能走行上那台模型",
    wokeBound.sessionId === bound.session.id &&
      tenthTail !== undefined &&
      tenthTail.sessionUpdate === "state_update" &&
      tenthTail.state === "idle" &&
      tenthTail.stopReason === "end_turn" &&
      fake.requests.length === requestsBeforeTenth + 1,
    'sessionId back, a last state_update with state "idle" and stopReason "end_turn", one more request',
    `${JSON.stringify(wokeBound)}, tail ${JSON.stringify(tenthTail)}, ${fake.requests.length - requestsBeforeTenth} new requests`,
  );

  const tenthFrames = tenthStream.updates
    .slice(0, tenthEnd + 1)
    .filter(
      (update) => update.sessionUpdate !== "user_message" && update.sessionUpdate !== "_session",
    );
  checkSegment(["10.6", "10.7", "10.8", "10.9"], tenthFrames.slice(1), REPLY);

  await rm(EDIT_ROOT, { recursive: true, force: true });
  await writeEditRoot(fake.url);

  hostF = startHost(fake.url, EDIT_ROOT);
  const urlF = await hostF.url;
  console.log(`host F ${urlF} (data root ${EDIT_ROOT})`);

  const wsClientF = wsClientOf(urlF, EDIT_ROOT);
  stops.push(() => wsClientF.close());
  const clientF = createTRPCClient({ links: [wsLink({ client: wsClientF })] });

  await mkdir(EDIT_PROJECT_DIR, { recursive: true });
  const projectF = await clientF["workspace.ensure"].mutate({ cwd: EDIT_PROJECT_DIR });

  const first = await clientF["session.create"].mutate({ workspaceId: projectF.workspace.id });
  const sessionA = first.session;
  console.log(`session.create (A) -> ${JSON.stringify(sessionA)}`);

  const RENAMED = "改过的名字";
  const renamed = await clientF["session.rename"].mutate({ sessionId: sessionA.id, name: RENAMED });
  console.log(`session.rename -> ${JSON.stringify(renamed.session)}`);
  const afterRename = await clientF["session.list"].query({ workspaceId: projectF.workspace.id });
  const viewRenamed = afterRename.sessions.find((view) => view.id === sessionA.id);
  check(
    '11.1 session.rename 交回的行 name 是新名字、nameSource 是 "user"，session.list 里也是这个新名字',
    renamed.session.name === RENAMED &&
      renamed.session.nameSource === "user" &&
      viewRenamed !== undefined &&
      viewRenamed.name === RENAMED &&
      viewRenamed.nameSource === "user",
    `name "${RENAMED}" with nameSource "user" in the reply and in the list`,
    `${JSON.stringify(renamed.session)} and ${JSON.stringify(viewRenamed)}`,
  );

  await sleep(10);
  const second = await clientF["session.create"].mutate({ workspaceId: projectF.workspace.id });
  const sessionB = second.session;
  const order = await clientF["session.list"].query({ workspaceId: projectF.workspace.id });
  check(
    "11.2 没有置顶时列表按 updatedAt 倒序：后建的 B 在前，先建的 A 在后",
    order.sessions[0]?.id === sessionB.id && order.sessions[1]?.id === sessionA.id,
    "[B, A]",
    JSON.stringify(order.sessions.map((view) => view.id)),
  );

  const pinnedOnce = await clientF["session.pin"].mutate({ sessionId: sessionA.id });
  console.log(`session.pin (no argument) -> ${JSON.stringify(pinnedOnce.session)}`);

  await sleep(10);
  await clientF["session.rename"].mutate({ sessionId: sessionB.id, name: "后改名的 B" });
  const whilePinned = await clientF["session.list"].query({ workspaceId: projectF.workspace.id });
  const pinnedTwice = await clientF["session.pin"].mutate({ sessionId: sessionA.id });

  await sleep(10);
  await clientF["session.rename"].mutate({ sessionId: sessionB.id, name: "再改一次名的 B" });
  const whileUnpinned = await clientF["session.list"].query({ workspaceId: projectF.workspace.id });
  check(
    "11.3 session.pin 不给 pinned 就翻转：第一次 true、第二次 false；置顶时压过 updatedAt 排在第一行，取消之后次序回到 updatedAt",
    pinnedOnce.session.pinned === true &&
      pinnedTwice.session.pinned === false &&
      whilePinned.sessions[0]?.id === sessionA.id &&
      whileUnpinned.sessions[0]?.id === sessionB.id,
    "pinned true then false; A first while pinned, B first again after unpinning",
    `pinned ${JSON.stringify(pinnedOnce.session.pinned)} then ${JSON.stringify(pinnedTwice.session.pinned)}, ${JSON.stringify(whilePinned.sessions.map((view) => view.id))} then ${JSON.stringify(whileUnpinned.sessions.map((view) => view.id))}`,
  );

  await clientF["session.wake"].mutate({ sessionId: sessionA.id });
  const editStream = subscribeUpdates(clientF, sessionA.id);
  await editStream.until(
    () => editStream.updates.length > 0,
    "the snapshot frame of the eleventh session",
  );

  const turnsEnded = () =>
    editStream.updates.filter((update) => update.stopReason !== undefined).length;

  const requestsBeforeEdit = fake.requests.length;
  await clientF["session.push"].mutate({ sessionId: sessionA.id, content: "换模型之前的一句" });
  await editStream.until(() => turnsEnded() === 1, "the turn before the model swap");
  const bodyBefore = fake.requests.at(-1)?.body ?? {};
  check(
    `11.4 换模型之前那一轮请求体里的 model 是 "${WIRE_A}"：这一段起手走的是配置里的 defaultModel`,
    bodyBefore.model === WIRE_A && fake.requests.length === requestsBeforeEdit + 1,
    `model "${WIRE_A}" and one new request`,
    `model ${JSON.stringify(bodyBefore.model)} and ${fake.requests.length - requestsBeforeEdit} new requests`,
  );

  const swapped = await clientF["session.setModel"].mutate({
    sessionId: sessionA.id,
    modelId: EDIT_MODEL_B,
  });
  console.log(`session.setModel -> ${JSON.stringify(swapped.session)}`);
  check(
    `11.5 session.setModel 交回的行 modelId 换成 "${EDIT_MODEL_B}"`,
    swapped.session.modelId === EDIT_MODEL_B,
    `modelId "${EDIT_MODEL_B}"`,
    `modelId ${JSON.stringify(swapped.session.modelId)}`,
  );

  await clientF["session.push"].mutate({ sessionId: sessionA.id, content: "换模型之后的一句" });
  await editStream.until(() => turnsEnded() === 2, "the turn after the model swap");
  const bodyAfter = fake.requests.at(-1)?.body ?? {};
  const swapTail = editStream.updates[editStream.updates.length - 1];
  check(
    `11.6 换模型之后投一句仍然跑得通（收尾 idle/end_turn），请求体里的 model 是新的 "${WIRE_B}"：换的是执行体手里那一台`,
    bodyAfter.model === WIRE_B &&
      swapTail?.sessionUpdate === "state_update" &&
      swapTail.state === "idle" &&
      swapTail.stopReason === "end_turn",
    `a request carrying model "${WIRE_B}" and a last state_update with state "idle" and stopReason "end_turn"`,
    `model ${JSON.stringify(bodyAfter.model)}, tail ${JSON.stringify(swapTail)}`,
  );

  const HELD = "被卡住的那一句";
  const QUEUED = "压在队列里的那一句";
  fake.hold(true);
  const requestsBeforeHold = fake.requests.length;
  await clientF["session.push"].mutate({ sessionId: sessionA.id, content: HELD });
  await editStream.until(
    () => fake.requests.length > requestsBeforeHold,
    "the held turn to reach the endpoint",
  );
  await clientF["session.push"].mutate({ sessionId: sessionA.id, content: QUEUED });

  const busy = await clientF["session.list"].query({ workspaceId: projectF.workspace.id });
  const busyView = busy.sessions.find((view) => view.id === sessionA.id);
  const quietView = busy.sessions.find((view) => view.id === sessionB.id);
  check(
    '11.7 session.list 每一行都有 alive 与 queued：正在跑、队列里还压着一条的那一行 alive true、queued 1、state "working"（在跑压过排队）；没唤醒的那一行 alive false、queued 0、没有 state',
    busy.sessions.every(
      (view) => typeof view.alive === "boolean" && typeof view.queued === "number",
    ) &&
      busyView?.alive === true &&
      busyView.queued === 1 &&
      busyView.state === "working" &&
      quietView?.alive === false &&
      quietView.queued === 0 &&
      quietView.state === undefined,
    'every row carrying alive and queued; the busy one alive with queued 1 and state "working"; the other not alive with queued 0 and no state',
    JSON.stringify(busy.sessions),
  );

  await clientF["session.setModel"].mutate({ sessionId: sessionA.id, modelId: EDIT_MODEL_A });
  fake.hold(false);
  await editStream.until(() => turnsEnded() === 4, "both turns around the swap to end");

  const editHistory = await clientF["session.history"].query({ sessionId: sessionA.id });
  const sayings = editHistory.messages.map((message) => ({
    role: message.role,
    text: textOf(message),
  }));
  const saidTimes = (sentence) =>
    sayings.filter((saying) => saying.role === "user" && saying.text === sentence).length;

  const repliesAfter = sayings
    .slice(sayings.findIndex((saying) => saying.text === HELD))
    .filter((saying) => saying.role === "assistant" && saying.text === REPLY).length;
  const bodyOfQueued = fake.requests.at(-1)?.body ?? {};
  check(
    "11.8 换模型那一拍没有丢掉队列：卡住那一句与压在队列里那一句都跑完了（各出现一次、后面各有一条回话），压着的那一轮用的是换完之后的模型",
    saidTimes(HELD) === 1 &&
      saidTimes(QUEUED) === 1 &&
      repliesAfter === 2 &&
      turnsEnded() === 4 &&
      bodyOfQueued.model === WIRE_A,
    `both sentences present once with two replies carrying "${REPLY}", four turns ended, the queued turn sent with model "${WIRE_A}"`,
    `${JSON.stringify(sayings)}, ${turnsEnded()} turns ended, the last request carrying ${JSON.stringify(bodyOfQueued.model)}`,
  );

  const emptyName = await failureOf(() =>
    clientF["session.rename"].mutate({ sessionId: sessionA.id, name: "   " }),
  );
  const emptyNameData = emptyName?.data ?? {};
  const keptName = await clientF["session.list"].query({ workspaceId: projectF.workspace.id });
  check(
    '11.9 session.rename 传一个空名字（这里是三个空格）被拒：hostCategory "invalid-params"，行上的名字没有变',
    emptyName !== undefined &&
      emptyNameData.hostCategory === "invalid-params" &&
      keptName.sessions.find((view) => view.id === sessionA.id)?.name === RENAMED,
    `hostCategory "invalid-params" and the name still "${RENAMED}"`,
    emptyName === undefined
      ? "no error, the name was accepted"
      : `hostCategory ${JSON.stringify(emptyNameData.hostCategory)} hostCode ${JSON.stringify(emptyNameData.hostCode)} message ${JSON.stringify(emptyName.message)}`,
  );

  const quietSwap = await clientF["session.setModel"].mutate({
    sessionId: sessionB.id,
    modelId: EDIT_MODEL_B,
  });
  const afterQuietSwap = await clientF["session.list"].query({
    workspaceId: projectF.workspace.id,
  });
  const quietAfter = afterQuietSwap.sessions.find((view) => view.id === sessionB.id);
  check(
    "11.10 session.setModel 对一段没唤醒的会话只改行：modelId 变了，它仍然 alive false、queued 0",
    quietSwap.session.modelId === EDIT_MODEL_B &&
      quietAfter?.alive === false &&
      quietAfter.queued === 0,
    `modelId "${EDIT_MODEL_B}" with alive false and queued 0`,
    `modelId ${JSON.stringify(quietSwap.session.modelId)}, ${JSON.stringify(quietAfter)}`,
  );

  await rm(TITLE_ROOT, { recursive: true, force: true });
  titleFake = await startFake({
    port: 0,
    reply: { content: REPLY },

    replies: [
      { content: REPLY },
      { content: TITLE_ANSWER_A },
      { content: REPLY },
      { content: REPLY },
      { content: TITLE_ANSWER_B },
      { content: TITLE_ANSWER_BAD },
    ],
  });
  await writeTitleRoot(titleFake.url);

  hostG = startHost(titleFake.url, TITLE_ROOT);
  const urlG = await hostG.url;
  console.log(`host G ${urlG} (data root ${TITLE_ROOT})`);

  const wsClientG = wsClientOf(urlG, TITLE_ROOT);
  stops.push(() => wsClientG.close());
  const clientG = createTRPCClient({ links: [wsLink({ client: wsClientG })] });

  await mkdir(TITLE_PROJECT_DIR, { recursive: true });
  const projectG = await clientG["workspace.ensure"].mutate({ cwd: TITLE_PROJECT_DIR });

  const viewOf = async (sessionId) => {
    const listed = await clientG["session.list"].query({ workspaceId: projectG.workspace.id });
    return listed.sessions.find((view) => view.id === sessionId);
  };

  const titled = await clientG["session.create"].mutate({ workspaceId: projectG.workspace.id });
  const sessionT = titled.session;
  console.log(`session.create (titled) -> ${JSON.stringify(sessionT)}`);
  await clientG["session.wake"].mutate({ sessionId: sessionT.id });
  const titleStream = subscribeUpdates(clientG, sessionT.id);
  await titleStream.until(
    () => titleStream.updates.length > 0,
    "the snapshot frame of the twelfth session",
  );

  const titleTurns = () =>
    titleStream.updates.filter((update) => update.stopReason !== undefined).length;

  const FIRST_SENTENCE = "第十二段的第一句：这段会话在讲自动起名";
  await clientG["session.push"].mutate({ sessionId: sessionT.id, content: FIRST_SENTENCE });
  await titleStream.until(() => titleTurns() === 1, "the first turn of the twelfth session");

  const fromTitle = await waitFor("the session to be titled", async () => {
    const view = await viewOf(sessionT.id);
    return view !== undefined && view.nameSource === "auto" ? view : undefined;
  });
  console.log(`session.list (titled) -> ${JSON.stringify(fromTitle)}`);
  check(
    `12.1 第一轮答完之后名字自己换了：不再是时刻串，nameSource 是 "auto"，name 是标题清完之后的样子 "${TITLE_NAME_A}"`,
    fromTitle.name === TITLE_NAME_A &&
      fromTitle.nameSource === "auto" &&
      fromTitle.name !== sessionT.name,
    `name "${TITLE_NAME_A}" with nameSource "auto", and not the placeholder "${sessionT.name}"`,
    `name ${JSON.stringify(fromTitle.name)} nameSource ${JSON.stringify(fromTitle.nameSource)}`,
  );

  const titleBody = titleFake.requests[1]?.body ?? {};
  const titlePrompt = titleBody.messages?.[0]?.content ?? "";
  const titledHistory = await clientG["session.history"].query({ sessionId: sessionT.id });
  check(
    "12.2 起名是一次独立调用：第二个请求带的是指令加那段正文，会话历史仍然只有一问一答两条",
    titleFake.requests.length === 2 &&
      titlePrompt.includes(FIRST_SENTENCE) &&
      titlePrompt.includes("short title") &&

      conversation(titledHistory.messages).length === 2,
    "two requests, the second carrying the instruction and the excerpt, and two messages in the history",
    `${titleFake.requests.length} requests, prompt ${JSON.stringify(titlePrompt)}, ${conversation(titledHistory.messages).length} messages`,
  );

  await clientG["session.push"].mutate({ sessionId: sessionT.id, content: "第十二段的第二句" });
  await titleStream.until(() => titleTurns() === 2, "the second turn of the twelfth session");
  await staysQuiet(
    () => titleFake.requests.length > 3,
    "a titling request after the second sentence",
    1500,
  );
  const afterSecond = await viewOf(sessionT.id);
  check(
    '12.3 用户说了第二句之后不再自动改名：名字仍是第一个标题，nameSource 仍是 "auto"，也没有多出一次起名请求',
    afterSecond?.name === TITLE_NAME_A &&
      afterSecond.nameSource === "auto" &&
      titleFake.requests.length === 3,
    `name "${TITLE_NAME_A}" with three requests in total`,
    `name ${JSON.stringify(afterSecond?.name)} with ${titleFake.requests.length} requests`,
  );

  const MINE = "我自己起的";
  const mine = await clientG["session.create"].mutate({ workspaceId: projectG.workspace.id });
  const sessionU = mine.session;
  await clientG["session.rename"].mutate({ sessionId: sessionU.id, name: MINE });
  await clientG["session.wake"].mutate({ sessionId: sessionU.id });
  const mineStream = subscribeUpdates(clientG, sessionU.id);
  await mineStream.until(
    () => mineStream.updates.length > 0,
    "the snapshot frame of the renamed session",
  );
  await clientG["session.push"].mutate({ sessionId: sessionU.id, content: "另一段会话的一句话" });
  await mineStream.until(
    () => turnEnd(mineStream.updates, 0) !== undefined,
    "the turn of the renamed session",
  );
  await staysQuiet(
    () => titleFake.requests.length > 4,
    "a titling request for a session the user named",
    1500,
  );
  const viewMine = await viewOf(sessionU.id);
  check(
    '12.4 用户自己改过名字的那一段不再被自动起名碰："我自己起的" 留着，nameSource 仍是 "user"',
    viewMine?.name === MINE && viewMine.nameSource === "user" && titleFake.requests.length === 4,
    `name "${MINE}" with nameSource "user" and four requests in total`,
    `name ${JSON.stringify(viewMine?.name)} nameSource ${JSON.stringify(viewMine?.nameSource)} with ${titleFake.requests.length} requests`,
  );

  const retitled = await clientG["session.retitle"].mutate({ sessionId: sessionT.id });
  console.log(`session.retitle -> ${JSON.stringify(retitled)}`);
  const viewAgain = await viewOf(sessionT.id);
  check(
    `12.5 session.retitle 重起一次：交回的名字是第二个标题 "${TITLE_NAME_B}"，nameSource 仍是 "auto"，列表里也换了`,
    retitled.name === TITLE_NAME_B &&
      retitled.nameSource === "auto" &&
      viewAgain?.name === TITLE_NAME_B &&
      viewAgain.nameSource === "auto",
    `name "${TITLE_NAME_B}" with nameSource "auto" in the reply and in the list`,
    `${JSON.stringify(retitled)} and ${JSON.stringify(viewAgain)}`,
  );

  const nothing = await clientG["session.retitle"].mutate({ sessionId: sessionT.id });
  console.log(`session.retitle (unusable answer) -> ${JSON.stringify(nothing)}`);
  const viewStill = await viewOf(sessionT.id);
  check(
    '12.6 模型回了用不了的东西（一串省略号）：retitle 交回 { name: null, why: "model-gave-nothing" }，名字原样留着',
    nothing.name === null &&
      nothing.why === "model-gave-nothing" &&
      viewStill?.name === TITLE_NAME_B,
    `{ name: null, why: "model-gave-nothing" } with the name still "${TITLE_NAME_B}"`,
    `${JSON.stringify(nothing)} with the name ${JSON.stringify(viewStill?.name)}`,
  );

  await rm(REWIND_ROOT, { recursive: true, force: true });
  await writeRewindRoot(fake.url);

  hostH = startHost(fake.url, REWIND_ROOT);
  const urlH = await hostH.url;
  console.log(`host H ${urlH} (data root ${REWIND_ROOT})`);

  const wsClientH = wsClientOf(urlH, REWIND_ROOT);
  stops.push(() => wsClientH.close());
  const clientH = createTRPCClient({ links: [wsLink({ client: wsClientH })] });

  await mkdir(REWIND_PROJECT_DIR, { recursive: true });
  const projectH = await clientH["workspace.ensure"].mutate({ cwd: REWIND_PROJECT_DIR });

  const REWIND_FIRST = "撤回段的第一句";
  const REWIND_SECOND = "撤回段的第二句";
  const REWIND_AFTER = "撤回之后重发的一句";

  const bornFirst = await clientH["session.create"].mutate({ workspaceId: projectH.workspace.id });
  const sessionR = bornFirst.session;

  await clientH["session.rename"].mutate({ sessionId: sessionR.id, name: "第十三段的那一段" });
  await clientH["session.wake"].mutate({ sessionId: sessionR.id });
  const rewindStream = subscribeUpdates(clientH, sessionR.id);
  await rewindStream.until(
    () => rewindStream.updates.length > 0,
    "the snapshot frame of the thirteenth session",
  );

  const rewindTurns = () =>
    rewindStream.updates.filter((update) => update.stopReason !== undefined).length;

  await clientH["session.push"].mutate({ sessionId: sessionR.id, content: REWIND_FIRST });
  await rewindStream.until(() => rewindTurns() === 1, "the first turn of the thirteenth session");
  await clientH["session.push"].mutate({ sessionId: sessionR.id, content: REWIND_SECOND });
  await rewindStream.until(() => rewindTurns() === 2, "the second turn of the thirteenth session");

  const beforeRewind = await clientH["session.history"].query({ sessionId: sessionR.id });
  console.log(`session.history (before the rewind) -> ${JSON.stringify(beforeRewind.messages)}`);
  const saidBeforeRewind = conversation(beforeRewind.messages);
  const askedFirst = saidBeforeRewind[0];
  check(
    "13.1 两轮跑完，历史是四条：问、答、问、答",
    saidBeforeRewind.length === 4 &&
      saidBeforeRewind[0]?.role === "user" &&
      textOf(saidBeforeRewind[0]) === REWIND_FIRST &&
      saidBeforeRewind[1]?.role === "assistant" &&
      saidBeforeRewind[2]?.role === "user" &&
      textOf(saidBeforeRewind[2]) === REWIND_SECOND &&
      saidBeforeRewind[3]?.role === "assistant",
    `four messages: "${REWIND_FIRST}", a reply, "${REWIND_SECOND}", a reply`,
    JSON.stringify(saidBeforeRewind),
  );

  const rewound = await clientH["session.rewind"].mutate({
    sessionId: sessionR.id,
    messageId: askedFirst.id,
  });
  console.log(`session.rewind -> ${JSON.stringify(rewound)}`);
  const afterRewind = await clientH["session.history"].query({ sessionId: sessionR.id });
  check(
    "13.2 撤回到第一句：content 就是那一句的正文原样（一句话就是一句话，不是块数组）、removed 是 4，之后 history 是空的（硬删，没有空壳）",
    rewound.removed === 4 &&
      rewound.content === REWIND_FIRST &&
      conversation(afterRewind.messages).length === 0,
    `removed 4, content "${REWIND_FIRST}" and an empty history`,
    `${JSON.stringify(rewound)} and ${JSON.stringify(afterRewind.messages)}`,
  );

  const removalFrame = await waitFor("the removal frame", () =>
    rewindStream.updates.find((update) => update.sessionUpdate === "_message_removed"),
  );
  check(
    '13.3 订阅上收到一片 "_message_removed"，messageId 就是被撤那条，removed 也是 4',
    removalFrame.messageId === askedFirst.id && removalFrame.removed === 4,
    `a "_message_removed" frame with messageId "${askedFirst.id}" and removed 4`,
    JSON.stringify(removalFrame),
  );

  await clientH["session.push"].mutate({ sessionId: sessionR.id, content: REWIND_AFTER });
  await rewindStream.until(() => rewindTurns() === 3, "the turn after the rewind");
  const afterAgain = await clientH["session.history"].query({ sessionId: sessionR.id });
  const saidAgain = conversation(afterAgain.messages);
  const againTail = rewindStream.updates.at(-1);
  check(
    "13.4 撤回之后同一段会话照样投得进、跑得完：收尾是 idle/end_turn，历史重新是一问一答",
    againTail?.sessionUpdate === "state_update" &&
      againTail.state === "idle" &&
      againTail.stopReason === "end_turn" &&
      saidAgain.length === 2 &&
      textOf(saidAgain[0]) === REWIND_AFTER &&
      saidAgain[1]?.role === "assistant",
    'a last state_update with state "idle" and stopReason "end_turn", and two messages again',
    `tail ${JSON.stringify(againTail)}, messages ${JSON.stringify(saidAgain)}`,
  );

  const bornOther = await clientH["session.create"].mutate({ workspaceId: projectH.workspace.id });
  const sessionS = bornOther.session;
  await clientH["session.rename"].mutate({ sessionId: sessionS.id, name: "第十三段的另一段" });
  await clientH["session.wake"].mutate({ sessionId: sessionS.id });
  const otherStream = subscribeUpdates(clientH, sessionS.id);
  await otherStream.until(
    () => otherStream.updates.length > 0,
    "the snapshot frame of the other session",
  );

  const otherTurns = () =>
    otherStream.updates.filter((update) => update.stopReason !== undefined).length;

  await clientH["session.push"].mutate({ sessionId: sessionS.id, content: "另一段的一句" });
  await otherStream.until(() => otherTurns() === 1, "the turn of the other session");
  const otherHistory = await clientH["session.history"].query({ sessionId: sessionS.id });
  const askedOther = conversation(otherHistory.messages)[0];
  const answeredOther = otherHistory.messages.find((message) => message.role === "assistant");

  const onAssistant = await failureOf(() =>
    clientH["session.rewind"].mutate({
      sessionId: sessionS.id,
      messageId: answeredOther.id,
    }),
  );
  const onAssistantData = onAssistant?.data ?? {};
  check(
    '13.5 撤回点落在 assistant 那条上被拒：hostCategory "invalid-params"，句子说清只能落在用户自己说过的话上',
    onAssistant !== undefined &&
      onAssistantData.hostCategory === "invalid-params" &&
      typeof onAssistant.message === "string" &&
      onAssistant.message.includes("撤回点只能是用户说的那一句"),
    'hostCategory "invalid-params" and a sentence naming the user message',
    onAssistant === undefined
      ? "no error, the rewind went through"
      : `hostCategory ${JSON.stringify(onAssistantData.hostCategory)} message ${JSON.stringify(onAssistant.message)}`,
  );

  const onGhost = await failureOf(() =>
    clientH["session.rewind"].mutate({
      sessionId: sessionS.id,
      messageId: "00000000-0000-4000-8000-000000000000",
    }),
  );
  const onGhostData = onGhost?.data ?? {};
  check(
    '13.6 撤回点落在一条不存在的消息上被拒：hostCategory "not-found"、hostCode "message-missing"',
    onGhost !== undefined &&
      onGhostData.hostCategory === "not-found" &&
      onGhostData.hostCode === "message-missing",
    'hostCategory "not-found", hostCode "message-missing"',
    onGhost === undefined
      ? "no error, the rewind went through"
      : `hostCategory ${JSON.stringify(onGhostData.hostCategory)} hostCode ${JSON.stringify(onGhostData.hostCode)}`,
  );

  const asleep = await clientH["session.create"].mutate({ workspaceId: projectH.workspace.id });
  const onAsleep = await failureOf(() =>
    clientH["session.rewind"].mutate({
      sessionId: asleep.session.id,
      messageId: askedOther.id,
    }),
  );
  const onAsleepData = onAsleep?.data ?? {};
  check(
    '13.7 指一段没唤醒的会话被拒：hostCategory "not-found"、hostCode "session-missing" —— 撤回不复活会话',
    onAsleep !== undefined &&
      onAsleepData.hostCategory === "not-found" &&
      onAsleepData.hostCode === "session-missing",
    'hostCategory "not-found", hostCode "session-missing"',
    onAsleep === undefined
      ? "no error, the rewind went through"
      : `hostCategory ${JSON.stringify(onAsleepData.hostCategory)} hostCode ${JSON.stringify(onAsleepData.hostCode)}`,
  );

  fake.hold(true);
  const requestsBeforeHeld = fake.requests.length;
  await clientH["session.push"].mutate({ sessionId: sessionS.id, content: "卡住的那一句" });
  await otherStream.until(
    () => fake.requests.length > requestsBeforeHeld,
    "the held turn to reach the endpoint",
  );
  const busyWorking = await failureOf(() =>
    clientH["session.rewind"].mutate({ sessionId: sessionS.id, messageId: askedOther.id }),
  );
  const busyWorkingData = busyWorking?.data ?? {};
  check(
    '13.8 跑着的时候撤回被拒：hostCategory "busy"、hostCode "busy"，details.reason 是 "working"',
    busyWorking !== undefined &&
      busyWorkingData.hostCategory === "busy" &&
      busyWorkingData.hostCode === "busy" &&
      busyWorkingData.hostDetails?.reason === "working",
    'hostCategory "busy", hostCode "busy" and details.reason "working"',
    busyWorking === undefined
      ? "no error, the rewind went through"
      : `hostCategory ${JSON.stringify(busyWorkingData.hostCategory)} hostCode ${JSON.stringify(busyWorkingData.hostCode)} details ${JSON.stringify(busyWorkingData.hostDetails)}`,
  );

  await clientH["session.push"].mutate({ sessionId: sessionS.id, content: "压在队列里的一句" });
  const busyPending = await failureOf(() =>
    clientH["session.rewind"].mutate({ sessionId: sessionS.id, messageId: askedOther.id }),
  );
  const busyPendingData = busyPending?.data ?? {};
  check(
    '13.9 那一轮还跑着、队列里又压了一句时撤回被拒：同样 "busy"，但 details.reason 是 "pending" —— 两种拒因分得开',
    busyPending !== undefined &&
      busyPendingData.hostCategory === "busy" &&
      busyPendingData.hostDetails?.reason === "pending" &&
      busyPendingData.hostDetails?.reason !== busyWorkingData.hostDetails?.reason,
    'hostCategory "busy" with details.reason "pending", different from the previous one',
    busyPending === undefined
      ? "no error, the rewind went through"
      : `hostCategory ${JSON.stringify(busyPendingData.hostCategory)} details ${JSON.stringify(busyPendingData.hostDetails)}`,
  );

  fake.hold(false);
  await otherStream.until(() => otherTurns() === 3, "both turns of the other session to end");

  await rm(CASCADE_ROOT, { recursive: true, force: true });
  await writeCascadeRoot(fake.url);

  hostI = startHost(fake.url, CASCADE_ROOT);
  const urlI = await hostI.url;
  console.log(`host I ${urlI} (data root ${CASCADE_ROOT})`);

  const wsClientI = wsClientOf(urlI, CASCADE_ROOT);
  stops.push(() => wsClientI.close());
  const clientI = createTRPCClient({ links: [wsLink({ client: wsClientI })] });

  await mkdir(CASCADE_PROJECT_DIR, { recursive: true });
  const KEPT_TEXT = "删项目不该碰这个文件";
  await writeFile(CASCADE_KEPT_FILE, `${KEPT_TEXT}\n`, "utf8");
  const projectI = await clientI["workspace.ensure"].mutate({ cwd: CASCADE_PROJECT_DIR });

  const doomedBorn = await clientI["session.create"].mutate({ workspaceId: projectI.workspace.id });
  const doomed = doomedBorn.session;

  await clientI["session.rename"].mutate({ sessionId: doomed.id, name: "第十四段被删掉的那一段" });
  await clientI["session.wake"].mutate({ sessionId: doomed.id });
  const doomedStream = subscribeUpdates(clientI, doomed.id);
  await doomedStream.until(
    () => doomedStream.updates.length > 0,
    "the snapshot frame of the doomed session",
  );
  await clientI["session.push"].mutate({ sessionId: doomed.id, content: "被删掉那一段的一句话" });
  await doomedStream.until(
    () => turnEnd(doomedStream.updates, 0) !== undefined,
    "the turn of the doomed session",
  );

  const cascadedBorn = await clientI["session.create"].mutate({
    workspaceId: projectI.workspace.id,
  });
  const cascaded = cascadedBorn.session;
  await clientI["session.rename"].mutate({
    sessionId: cascaded.id,
    name: "随项目一起删掉的那一段",
  });
  await clientI["session.wake"].mutate({ sessionId: cascaded.id });
  const cascadedStream = subscribeUpdates(clientI, cascaded.id);
  await cascadedStream.until(
    () => cascadedStream.updates.length > 0,
    "the snapshot frame of the kept session",
  );
  await clientI["session.push"].mutate({
    sessionId: cascaded.id,
    content: "随项目删掉那一段的第一句",
  });
  await cascadedStream.until(
    () => turnEnd(cascadedStream.updates, 0) !== undefined,
    "the first turn of the kept session",
  );

  fake.hold(true);
  const requestsBeforeQueued = fake.requests.length;
  await clientI["session.push"].mutate({ sessionId: cascaded.id, content: "卡在端点上的那一句" });
  await cascadedStream.until(
    () => fake.requests.length > requestsBeforeQueued,
    "the held turn of the kept session",
  );
  await clientI["session.push"].mutate({ sessionId: cascaded.id, content: "压在队列里的那一句" });

  const doomedCost = await clientI["session.cost"].query({ sessionId: doomed.id });
  console.log(`session.cost (doomed) -> ${JSON.stringify(doomedCost)}`);
  check(
    "14.1 session.cost 交回这一段真实的消息条数 4（头部那两条 system 消息 —— 助手定义里那几条提示词 ＋ 那一条 hidden 的记忆消息 —— ＋ 一问一答），assets 是 0：素材域没搬，这一格不猜",
    doomedCost.messages === 4 && doomedCost.assets === 0,
    "messages 4 and assets 0",
    JSON.stringify(doomedCost),
  );

  const cascadedCost = await clientI["session.cost"].query({ sessionId: cascaded.id });
  console.log(`session.cost (the second session) -> ${JSON.stringify(cascadedCost)}`);
  check(
    "14.2 还没跑完那两句也算在代价里：第二段 messages 是 6（头部那两条 system 消息 ＋ 一问一答 + 卡住那一句 + 压着那一句），assets 是 0",
    cascadedCost.messages === 6 && cascadedCost.assets === 0,
    "messages 6 and assets 0",
    JSON.stringify(cascadedCost),
  );

  const deletedDoomed = await clientI["session.delete"].mutate({ sessionId: doomed.id });
  console.log(`session.delete -> ${JSON.stringify(deletedDoomed)}`);
  check(
    "14.3 session.delete 交回的计数与代价对得上：messages 是 4（与这一段的代价同一个数，含头部那两条 system 消息）、inbox 0、sessions 1",
    deletedDoomed.messages === doomedCost.messages &&
      deletedDoomed.inbox === 0 &&
      deletedDoomed.sessions === 1,
    `messages ${doomedCost.messages}, inbox 0 and sessions 1`,
    JSON.stringify(deletedDoomed),
  );

  const streamEnded = await waitFor(
    "the subscription of the deleted session to end",
    () => doomedStream.completed,
  );
  const listedAfterDelete = await clientI["session.list"].query({
    workspaceId: projectI.workspace.id,
  });
  const historyAfterDelete = await failureOf(() =>
    clientI["session.history"].query({ sessionId: doomed.id }),
  );
  const againDeleted = await clientI["session.delete"].mutate({ sessionId: doomed.id });
  console.log(`session.delete (again) -> ${JSON.stringify(againDeleted)}`);
  check(
    "14.4 删完之后 session.list 里没有它、session.history 回 not-found、再删一次仍成功且三个计数都是 0（活物也真的杀了：那一段的订阅收了尾）",
    streamEnded === true &&
      !listedAfterDelete.sessions.some((view) => view.id === doomed.id) &&
      historyAfterDelete?.data?.hostCategory === "not-found" &&
      againDeleted.messages === 0 &&
      againDeleted.inbox === 0 &&
      againDeleted.sessions === 0,
    "the subscription ended, no row in the list, not-found from the history and zeroes from the second delete",
    `ended=${String(streamEnded)}, list=${JSON.stringify(listedAfterDelete.sessions.map((view) => view.id))}, history=${JSON.stringify(historyAfterDelete?.data?.hostCategory)}, again=${JSON.stringify(againDeleted)}`,
  );

  const removedProject = await clientI["workspace.remove"].mutate({
    workspaceId: projectI.workspace.id,
  });
  console.log(`workspace.remove -> ${JSON.stringify(removedProject)}`);
  const workspacesAfter = await clientI["workspace.list"].query();
  const sessionsAfter = await clientI["session.list"].query({});

  check(
    "14.5 workspace.remove 交回的代价与那一段对得上：sessions 里是那一段的 id、messages 6（含头部那两条 system 消息）、inbox 1",
    JSON.stringify(removedProject.sessions) === JSON.stringify([cascaded.id]) &&
      removedProject.messages === 6 &&
      removedProject.inbox === 1,
    `sessions [${cascaded.id}], messages 6, inbox 1`,
    JSON.stringify(removedProject),
  );

  check(
    "14.6 删完之后 workspace.list 里没有这个项目，session.list 里也没有它名下的那一段",
    !workspacesAfter.some((row) => row.id === projectI.workspace.id) &&
      !sessionsAfter.sessions.some((view) => view.id === cascaded.id),
    "neither the workspace nor its session is listed",
    `workspaces ${JSON.stringify(workspacesAfter.map((row) => row.id))}, sessions ${JSON.stringify(sessionsAfter.sessions.map((view) => view.id))}`,
  );

  const dirOnDisk = statSync(CASCADE_PROJECT_DIR, { throwIfNoEntry: false });
  const fileOnDisk = statSync(CASCADE_KEPT_FILE, { throwIfNoEntry: false });
  const keptText = fileOnDisk?.isFile() === true ? readFileSync(CASCADE_KEPT_FILE, "utf8") : "";
  check(
    "14.7 磁盘上那个目录还在、里面那个文件还在、内容一字不差：删项目不碰盘",
    dirOnDisk?.isDirectory() === true &&
      fileOnDisk?.isFile() === true &&
      keptText.trim() === KEPT_TEXT,
    `the directory "${CASCADE_PROJECT_DIR}" with "${CASCADE_KEPT_FILE}" still holding "${KEPT_TEXT}"`,
    `dir=${String(dirOnDisk?.isDirectory())} file=${String(fileOnDisk?.isFile())} text=${JSON.stringify(keptText)}`,
  );

  fake.hold(false);

  await rm(ASSET_ROOT, { recursive: true, force: true });
  await mkdir(ASSET_PROJECT_DIR, { recursive: true });
  await writeFile(ASSET_PICTURE, ASSET_PNG);

  const viewing = {
    toolCalls: [
      {
        id: "view-1",
        name: "view_image",
        arguments: JSON.stringify({ path_or_url: "picture.png" }),
      },
    ],
  };
  assetFake = await startFake({
    port: 0,
    replies: [
      viewing,
      { content: "看到了" },
      viewing,
      { content: "看到了" },
      viewing,
      { content: "看到了" },
    ],
  });
  await writeAssetRoot(assetFake.url);

  hostJ = startHost(assetFake.url, ASSET_ROOT);
  const urlJ = await hostJ.url;
  console.log(`host J ${urlJ} (data root ${ASSET_ROOT})`);

  const wsClientJ = wsClientOf(urlJ, ASSET_ROOT);
  stops.push(() => wsClientJ.close());
  const clientJ = createTRPCClient({ links: [wsLink({ client: wsClientJ })] });
  const projectJ = await clientJ["workspace.ensure"].mutate({ cwd: ASSET_PROJECT_DIR });
  const blobFile = resolve(
    ASSET_PATHS.blobDir,
    createHash("sha256").update(ASSET_PNG).digest("hex"),
  );
  const blobThere = () => statSync(blobFile, { throwIfNoEntry: false }) !== undefined;

  async function viewingSession(name) {
    const born = await clientJ["session.create"].mutate({
      workspaceId: projectJ.workspace.id,
      agentId: ASSET_AGENT_ID,
    });

    await clientJ["session.rename"].mutate({ sessionId: born.session.id, name });
    const before = await clientJ["session.cost"].query({ sessionId: born.session.id });
    await clientJ["session.wake"].mutate({ sessionId: born.session.id });
    const stream = subscribeUpdates(clientJ, born.session.id);
    await stream.until(
      () => stream.updates.length > 0,
      "the snapshot frame of the viewing session",
    );
    await clientJ["session.push"].mutate({ sessionId: born.session.id, content: "看看这张图" });
    await stream.until(
      () => turnEnd(stream.updates, 0) !== undefined,
      "the turn of the viewing session",
    );
    const after = await clientJ["session.cost"].query({ sessionId: born.session.id });
    return { id: born.session.id, before, after };
  }

  const alone = await viewingSession("一个人看图的那一段");
  console.log(`session.cost (after view_image) -> ${JSON.stringify(alone.after)}`);
  check(
    "15.1 一段会话 view_image 一次：session.cost 的 assets 从 0 变成 1，数据根的 assets 目录里落了一份字节",
    alone.before.assets === 0 && alone.after.assets === 1 && blobThere(),
    "assets 0 then 1, and one blob on disk",
    JSON.stringify({ before: alone.before, after: alone.after, blob: blobThere() }),
  );

  const aloneDeleted = await clientJ["session.delete"].mutate({ sessionId: alone.id });
  console.log(`session.delete (the only user of the image) -> ${JSON.stringify(aloneDeleted)}`);
  check(
    "15.2 那一段是这份素材唯一的引用者：删掉之后 blobs 里那个文件跟着没了",
    !blobThere(),
    "no blob left under the data root",
    `deleted=${JSON.stringify(aloneDeleted)} blob=${blobThere()}`,
  );

  const keeper = await viewingSession("还留着的那一段");
  const sharer = await viewingSession("另一个也在看同一张图的那一段");
  const blobCount = readdirSync(ASSET_PATHS.blobDir).length;
  check(
    "15.3 两段会话看的是同一张图：字节只落一份（内容摘要去重），两段的代价都是 1",
    keeper.after.assets === 1 && sharer.after.assets === 1 && blobCount === 1,
    "one blob on disk and assets 1 for both",
    JSON.stringify({ keeper: keeper.after, sharer: sharer.after, blobCount }),
  );

  await clientJ["session.delete"].mutate({ sessionId: keeper.id });
  check(
    "15.4 另一段还指着同一张图：删掉其中一段之后，那个文件还在",
    blobThere(),
    "the blob is still there",
    `blob=${blobThere()}`,
  );

  await clientJ["session.delete"].mutate({ sessionId: sharer.id });
  check(
    "15.5 最后一段也删掉：引用归零的那一刻，那个文件才没了",
    !blobThere(),
    "no blob left under the data root",
    `blob=${blobThere()}`,
  );

  await rm(STATE_ROOT, { recursive: true, force: true });
  await mkdir(STATE_PROJECT_DIR, { recursive: true });
  stateFake = await startFake({ port: 0, reply: { content: "好" } });
  await writeStateRoot(stateFake.url);

  hostK = startHost(stateFake.url, STATE_ROOT);
  const urlK = await hostK.url;
  console.log(`host K ${urlK} (data root ${STATE_ROOT})`);

  const wsClientK = wsClientOf(urlK, STATE_ROOT);
  stops.push(() => wsClientK.close());
  const clientK = createTRPCClient({ links: [wsLink({ client: wsClientK })] });
  const projectK = await clientK["workspace.ensure"].mutate({ cwd: STATE_PROJECT_DIR });

  const bornK = await clientK["session.create"].mutate({ workspaceId: projectK.workspace.id });
  const sessionK = bornK.session;

  await clientK["session.rename"].mutate({ sessionId: sessionK.id, name: "第十六段的那一段" });
  await clientK["session.wake"].mutate({ sessionId: sessionK.id });
  const stateStream = subscribeUpdates(clientK, sessionK.id);
  await stateStream.until(
    () => stateStream.updates.length > 0,
    "the snapshot frame of the idle session",
  );
  check(
    "16.1 空着的会话挂上订阅：第一片是 state_update idle，没有结束原因（快照不是一段的尾）",
    stateStream.updates[0]?.sessionUpdate === "state_update" &&
      stateStream.updates[0].state === "idle" &&
      stateStream.updates[0].stopReason === undefined,
    'a first state_update with state "idle" and no stopReason',
    JSON.stringify(stateStream.updates[0]),
  );

  stateFake.hold(true);
  const stateRequestsBeforeHold = stateFake.requests.length;
  await clientK["session.push"].mutate({ sessionId: sessionK.id, content: "第十六段第一句" });
  await stateStream.until(
    () =>
      stateFake.requests.length > stateRequestsBeforeHold && runningCount(stateStream.updates) > 0,
    "the first turn to start and reach the endpoint",
  );

  await clientK["session.push"].mutate({ sessionId: sessionK.id, content: "第十六段第二句" });

  const stateBusyView = (
    await clientK["session.list"].query({ workspaceId: projectK.workspace.id })
  ).sessions.find((view) => view.id === sessionK.id);
  console.log(
    `session.list (running, one queued) -> ${JSON.stringify(stateBusyView?.state)} / ${stateBusyView?.queued}`,
  );
  check(
    '16.2 一轮跑到一半时投一句：session.list 那一行是 state "working" 与 queued 1（在跑压过排队，不是 pending）',
    stateBusyView?.alive === true &&
      stateBusyView.state === "working" &&
      stateBusyView.queued === 1,
    'state "working" with queued 1',
    JSON.stringify({
      state: stateBusyView?.state,
      queued: stateBusyView?.queued,
      alive: stateBusyView?.alive,
    }),
  );

  const lateStream = subscribeUpdates(clientK, sessionK.id);
  await lateStream.until(
    () => lateStream.updates.length > 0,
    "the snapshot frame of the late subscription",
  );
  check(
    "16.3 在跑的现场新挂一条订阅：第一片是 state_update running，不是 idle（界面不会先画「没在跑」再出字）",
    lateStream.updates[0]?.sessionUpdate === "state_update" &&
      lateStream.updates[0].state === "running",
    'a first state_update with state "running"',
    JSON.stringify(lateStream.updates[0]),
  );

  stateFake.hold(false);

  await stateStream.until(() => {
    const end = turnEnd(stateStream.updates, 0);
    const after = end === undefined ? [] : stateStream.updates.slice(end + 1, end + 3);
    return (
      after[0]?.sessionUpdate === "state_update" &&
      after[0].state === "pending" &&
      after[1]?.sessionUpdate === "state_update" &&
      after[1].state === "running"
    );
  }, "the held turn to end");
  const heldEnd = turnEnd(stateStream.updates, 0);
  const afterHeldEnd = () => stateStream.updates.slice(heldEnd + 1);
  console.log(
    `frames around the release -> ${JSON.stringify(stateStream.updates.slice(heldEnd, heldEnd + 4))}`,
  );
  check(
    "16.4 放流之后：先一条 state_update idle（stopReason 是 end_turn）收尾，紧接着 pending（队列里那一句还没被取走）再 running（那一句自己开跑）",
    stateStream.updates[heldEnd].state === "idle" &&
      stateStream.updates[heldEnd].stopReason === "end_turn" &&
      afterHeldEnd()[0]?.sessionUpdate === "state_update" &&
      afterHeldEnd()[0].state === "pending" &&
      afterHeldEnd()[1]?.sessionUpdate === "state_update" &&
      afterHeldEnd()[1].state === "running",
    "idle/end_turn followed by pending then running",
    JSON.stringify(stateStream.updates.slice(heldEnd, heldEnd + 3)),
  );

  await stateStream.until(() => turnEnd(afterHeldEnd(), 0) !== undefined, "the queued turn to end");
  const settledView = (
    await clientK["session.list"].query({ workspaceId: projectK.workspace.id })
  ).sessions.find((view) => view.id === sessionK.id);
  check(
    '16.5 两句都跑完：session.list 给 state "idle" 与 queued 0',
    settledView?.state === "idle" && settledView.queued === 0,
    'state "idle" with queued 0',
    JSON.stringify({ state: settledView?.state, queued: settledView?.queued }),
  );

  const repeats = (updates) => {
    const frames = updates.filter((update) => update.sessionUpdate === "state_update");
    const twice = [];
    for (let at = 1; at < frames.length; at += 1) {
      if (frames[at].state === frames[at - 1].state) twice.push({ at, state: frames[at].state });
    }
    return { frames: frames.length, twice };
  };
  const seenEarly = repeats(stateStream.updates);
  const seenLate = repeats(lateStream.updates);
  console.log(
    `state_update frames -> early ${seenEarly.frames}, late ${seenLate.frames}; repeats ${JSON.stringify([seenEarly.twice, seenLate.twice])}`,
  );
  check(
    "16.6 不发重复状态：两条订阅上，state_update 的 state 都没有连着两次同一个值（idle→pending→running→idle→pending→running→idle）",
    seenEarly.frames >= 5 && seenEarly.twice.length === 0 && seenLate.twice.length === 0,
    "no two consecutive state_updates carrying the same state",
    JSON.stringify({ early: seenEarly, late: seenLate }),
  );

  const viewOfK = async () =>
    (await clientK["session.list"].query({ workspaceId: projectK.workspace.id })).sessions.find(
      (view) => view.id === sessionK.id,
    );

  const saidIn = (request) =>
    request.body.messages
      .filter((message) => message.role === "user")
      .map((message) => message.content);

  const gatedRequestsBefore = stateFake.requests.length;
  const closedGates = await clientK["session.gates"].mutate({
    sessionId: sessionK.id,
    outputPaused: true,
  });
  console.log(`session.gates (outputPaused true) -> ${JSON.stringify(closedGates.outputPaused)}`);
  check(
    "17.1 关输出闸：session.gates 交回的那一行 outputPaused true，state 仍是 idle、queued 0（闸不改状态）",
    closedGates.outputPaused === true &&
      closedGates.inputPaused === false &&
      closedGates.state === "idle" &&
      closedGates.queued === 0,
    "outputPaused true with state idle and queued 0",
    JSON.stringify({
      gates: closedGates.outputPaused,
      state: closedGates.state,
      queued: closedGates.queued,
    }),
  );

  await clientK["session.push"].mutate({ sessionId: sessionK.id, content: "闸后第一句" });
  await clientK["session.push"].mutate({ sessionId: sessionK.id, content: "闸后第二句" });
  await staysQuiet(
    () => stateFake.requests.length > gatedRequestsBefore,
    "the gated turn to reach the endpoint",
    500,
  );
  const gatedView = await viewOfK();
  console.log(
    `session.list (output gate closed, two queued) -> ${JSON.stringify({ state: gatedView?.state, queued: gatedView?.queued, outputPaused: gatedView?.outputPaused })}`,
  );
  check(
    '17.2 闸关着投两句：假端点 0 请求，列表那一行是 state "pending"（队列里压着两句没被取走）、queued 2、outputPaused true',
    stateFake.requests.length === gatedRequestsBefore &&
      gatedView?.state === "pending" &&
      gatedView.queued === 2 &&
      gatedView.outputPaused === true,
    "no request, pending with queued 2 and outputPaused true",
    JSON.stringify({
      requests: stateFake.requests.length - gatedRequestsBefore,
      state: gatedView?.state,
      queued: gatedView?.queued,
      outputPaused: gatedView?.outputPaused,
    }),
  );

  const gatedStream = subscribeUpdates(clientK, sessionK.id);
  await gatedStream.until(
    () => gatedStream.updates.length > 0,
    "the snapshot frame with the output gate closed",
  );
  check(
    "17.3 闸关着时新挂的订阅：第一片仍是 state_update pending（队列里压着的那两句），不是 running",
    gatedStream.updates[0]?.sessionUpdate === "state_update" &&
      gatedStream.updates[0].state === "pending",
    'a first state_update with state "pending"',
    JSON.stringify(gatedStream.updates[0]),
  );

  const openedGate = await clientK["session.continue"].mutate({ sessionId: sessionK.id });
  const resumedFrom = gatedStream.updates.length;

  await gatedStream.until(
    () => turnEnd(gatedStream.updates, resumedFrom) !== undefined,
    "the gated turns to run",
  );
  const gatesSettled = await waitFor("the two gated sentences to be taken and run", async () => {
    const view = await viewOfK();
    return view?.state === "idle" && view.queued === 0 ? view : undefined;
  });
  const gateSayings = (
    await clientK["session.history"].query({ sessionId: sessionK.id })
  ).messages.map((entry) => textOf(entry));
  const gateFirstAt = gateSayings.lastIndexOf("闸后第一句");
  const gateSecondAt = gateSayings.lastIndexOf("闸后第二句");
  check(
    "17.4 session.continue 开闸：交回的那一行 outputPaused 变回 false，压着的那两句都被取走跑完（queued 0）",
    openedGate.outputPaused === false &&
      gatesSettled.queued === 0 &&
      gateFirstAt >= 0 &&
      gateSecondAt > gateFirstAt,
    "outputPaused false, both sentences taken and run in order, queued 0",
    JSON.stringify({
      outputPaused: openedGate.outputPaused,
      queued: gatesSettled.queued,
      state: gatesSettled.state,
      sayings: gateSayings,
    }),
  );

  const gatedRequests = stateFake.requests.slice(gatedRequestsBefore);
  const lastGatedSaid = saidIn(gatedRequests.at(-1) ?? { body: { messages: [] } });
  const firstInRequestAt = lastGatedSaid.lastIndexOf("闸后第一句");
  const secondInRequestAt = lastGatedSaid.lastIndexOf("闸后第二句");
  console.log(`gated turns -> ${JSON.stringify(gatedRequests.map(saidIn))}`);

  check(
    '17.5 开闸之后两句按原顺序跑完：请求体里「闸后第一句」在前、「闸后第二句」在后，收尾是 state "idle"、queued 0',
    gatedRequests.length >= 1 &&
      firstInRequestAt >= 0 &&
      secondInRequestAt > firstInRequestAt &&
      gatesSettled?.state === "idle" &&
      gatesSettled.queued === 0,
    "at least one request carrying both sentences in order, then idle with queued 0",
    JSON.stringify({
      requests: gatedRequests.map(saidIn),
      state: gatesSettled?.state,
      queued: gatesSettled?.queued,
    }),
  );

  const cancelHistoryBefore = (await clientK["session.history"].query({ sessionId: sessionK.id }))
    .messages;
  const gateRepliesBefore = cancelHistoryBefore.filter(
    (entry) => entry.role === "assistant" && textOf(entry).length > 0,
  ).length;
  stateFake.hold(true);
  const beforeCancelRequests = stateFake.requests.length;
  await clientK["session.push"].mutate({ sessionId: sessionK.id, content: "要掐掉的那一句" });
  await waitFor(
    "the turn to be cancelled to reach the endpoint",
    () => stateFake.requests.length > beforeCancelRequests || undefined,
  );
  const cancelFrom = gatedStream.updates.length;
  await clientK["session.cancel"].mutate({ sessionId: sessionK.id });
  await gatedStream.until(
    () => turnEnd(gatedStream.updates, cancelFrom) !== undefined,
    "the cancelled turn to end",
  );
  await sleep(100);
  stateFake.hold(false);
  await sleep(100);
  const afterCancelView = await viewOfK();
  const cancelHistoryAfter = (await clientK["session.history"].query({ sessionId: sessionK.id }))
    .messages;
  const gateRepliesAfter = cancelHistoryAfter.filter(
    (entry) => entry.role === "assistant" && textOf(entry).length > 0,
  ).length;
  console.log(
    `session.cancel -> ${JSON.stringify({ outputPaused: afterCancelView?.outputPaused, before: gateRepliesBefore, after: gateRepliesAfter })}`,
  );
  check(
    "17.6 中断之后 outputPaused 是 true，且历史里没有新的回话（被掐那一轮半截除外，queue 里也没有人再跑）",
    afterCancelView?.outputPaused === true &&
      gateRepliesAfter === gateRepliesBefore &&
      afterCancelView.queued === 0 &&
      afterCancelView.state === "idle",
    "outputPaused true, no new reply and nothing left queued",
    JSON.stringify({
      outputPaused: afterCancelView?.outputPaused,
      before: gateRepliesBefore,
      after: gateRepliesAfter,
      queued: afterCancelView?.queued,
    }),
  );

  const beforeInputView = await viewOfK();
  const closedInput = await clientK["session.gates"].mutate({
    sessionId: sessionK.id,
    inputPaused: true,
  });
  const rejected = await failureOf(() =>
    clientK["session.push"].mutate({ sessionId: sessionK.id, content: "闸关着时投的话" }),
  );
  const afterInputView = await viewOfK();
  console.log(
    `session.push (input gate closed) -> ${JSON.stringify({ category: rejected?.data?.hostCategory, code: rejected?.data?.hostCode })}`,
  );
  check(
    "17.7 输入闸关着时投递被拒：交回一句成品句子（busy / input-paused），队列条数一个字节不动",
    closedInput.inputPaused === true &&
      rejected !== undefined &&
      rejected.data?.hostCategory === "busy" &&
      rejected.data?.hostCode === "input-paused" &&
      afterInputView.queued === beforeInputView.queued,
    'busy with code "input-paused" and an unchanged queue',
    JSON.stringify({
      inputPaused: closedInput.inputPaused,
      error: rejected?.data,
      queued: [beforeInputView.queued, afterInputView.queued],
    }),
  );

  await rm(NOTICE_ROOT, { recursive: true, force: true });
  await mkdir(NOTICE_PROJECT_DIR, { recursive: true });
  noticeFake = await startFake({ port: 0, reply: { content: "好" } });
  await writeNoticeRoot(noticeFake.url);

  const writing = openNoticeApp();
  await writing.start();
  const projectL = writing.workspaces.ensure(NOTICE_PROJECT_DIR);
  const sessionL = writing.sessions.create({ workspaceId: projectL.id }).id;
  const sessionNotice = writing.notices.push({
    level: "warning",
    code: "context_guard",
    message: "输入用了 12000 tokens，超过了防护阈值 10000",
    durationMs: null,
    sessionId: sessionL,
  });
  const globalNotice = writing.notices.push({
    level: "info",
    code: "update_available",
    message: "有新版本可以装了",
    durationMs: null,
  });
  writing.store.close();

  hostM = startHost(noticeFake.url, NOTICE_ROOT);
  const urlM = await hostM.url;
  console.log(`host M ${urlM} (data root ${NOTICE_ROOT})`);
  const wsClientM = wsClientOf(urlM, NOTICE_ROOT);
  stops.push(() => wsClientM.close());
  const clientM = createTRPCClient({ links: [wsLink({ client: wsClientM })] });

  const scoped = await clientM["notice.list"].query({ sessionId: sessionL });
  const everything = await clientM["notice.list"].query({});
  console.log(`notice.list -> ${JSON.stringify(scoped.notices.map(noticeShape))}`);
  check(
    "18.1 写进去的那一条（durationMs: null）：notice.list 按会话读得到它，七格逐字相同（level / code / message / createdAt 都在）",
    scoped.notices.length === 1 &&
      JSON.stringify(noticeShape(scoped.notices[0])) ===
        JSON.stringify(noticeShape(sessionNotice)) &&
      scoped.notices[0].durationMs === null &&
      everything.notices.length === 2,
    "one session notice matching the written row, two notices overall",
    JSON.stringify({ scoped: scoped.notices.map(noticeShape), all: everything.notices.length }),
  );

  await stopHost(hostM);
  hostN = startHost(noticeFake.url, NOTICE_ROOT);
  const urlN = await hostN.url;
  console.log(`host N ${urlN} (data root ${NOTICE_ROOT})`);
  const wsClientN = wsClientOf(urlN, NOTICE_ROOT);
  stops.push(() => wsClientN.close());
  const clientN = createTRPCClient({ links: [wsLink({ client: wsClientN })] });

  const reopened = await clientN["notice.list"].query({ sessionId: sessionL });
  check(
    "18.2 重启之后还在：同一份数据根的第二台宿主读到的是同一条（id 与 createdAt 都一样）",
    reopened.notices.length === 1 &&
      reopened.notices[0].id === sessionNotice.id &&
      reopened.notices[0].createdAt === sessionNotice.createdAt,
    "the same row read by a second host",
    JSON.stringify(reopened.notices.map(noticeShape)),
  );

  const cleared = await clientN["notice.clear"].mutate({ sessionId: sessionL });
  const scopedAfterClear = await clientN["notice.list"].query({ sessionId: sessionL });
  const allAfterClear = await clientN["notice.list"].query({});
  console.log(
    `notice.clear (by session) -> ${JSON.stringify({ cleared, scoped: scopedAfterClear.notices.length, all: allAfterClear.notices.map((notice) => notice.code) })}`,
  );
  check(
    "18.3 notice.clear 按会话清：那一段读空了，另一条全局的还在（清一段不连坐全局那几条）",
    Object.keys(cleared).length === 0 &&
      scopedAfterClear.notices.length === 0 &&
      allAfterClear.notices.length === 1 &&
      allAfterClear.notices[0].id === globalNotice.id,
    "the session scope empty and the global notice still there",
    JSON.stringify({
      scoped: scopedAfterClear.notices.length,
      all: allAfterClear.notices.map((notice) => notice.code),
    }),
  );

  await stopHost(hostN);

  const reading = openNoticeApp();
  await reading.start();
  const watching = await reading.sessions.wake(sessionL);
  const frames = [];
  void (async () => {
    for await (const frame of sessionUpdates(watching, sessionL)) {
      frames.push(sessionUpdateFrameSchema.parse(frame));
    }
  })();
  await waitFor("the snapshot frame of the notice session", () => frames.length > 0);

  const streamed = reading.notices.push({
    level: "error",
    code: "handoff_failed",
    message: "交接失败了：原因见日志",
    durationMs: null,
    sessionId: sessionL,
  });
  await waitFor("the _notice frame on the session subscription", () =>
    frames.find((frame) => frame.update.sessionUpdate === "_notice"),
  );
  const noticeFrame = frames.find((frame) => frame.update.sessionUpdate === "_notice");
  const listedNow = reading.notices.list(sessionL);
  console.log(`session.update (_notice) -> ${JSON.stringify(noticeFrame)}`);
  check(
    "18.4 会话级通知从订阅上出去：那一片是 _notice，载荷与 notice.list 里那一条逐字相同，片上的 sessionId 就是这一段",
    noticeFrame !== undefined &&
      noticeFrame.sessionId === sessionL &&
      noticeFrame.update.sessionUpdate === "_notice" &&
      listedNow[0]?.id === streamed.id &&
      JSON.stringify(noticeShape(noticeFrame.update.notice)) ===
        JSON.stringify(noticeShape(listedNow[0])),
    "a _notice frame carrying the row notice.list returns",
    JSON.stringify({ frame: noticeFrame, listed: listedNow.map(noticeShape) }),
  );

  const beforeGlobal = frames.length;
  const globalAgain = reading.notices.push({
    level: "info",
    code: "update_available",
    message: "全局的那一条不上流",
    durationMs: null,
  });
  await staysQuiet(() => frames.length > beforeGlobal, "a frame for a global notice", 400);
  const listedGlobals = reading.notices.list();
  console.log(
    `global notice -> ${JSON.stringify({ extraFrames: frames.length - beforeGlobal, listed: listedGlobals.map((notice) => notice.code) })}`,
  );
  check(
    "18.5 全局通知（没有 sessionId）不上流：订阅上一片都没多，而 notice.list 读得到它",
    frames.length === beforeGlobal && listedGlobals.some((notice) => notice.id === globalAgain.id),
    "no extra frame and the notice readable",
    JSON.stringify({
      extraFrames: frames.length - beforeGlobal,
      codes: listedGlobals.map((notice) => notice.code),
    }),
  );

  const leaving = reading.notices.push({
    level: "info",
    code: "session_gone_probe",
    message: "这一条跟着会话一起没",
    durationMs: null,
    sessionId: sessionL,
  });
  await reading.sessions.delete(sessionL);
  const afterDelete = reading.notices.list(sessionL);
  const globalsLeft = reading.notices.list();
  console.log(
    `session.delete -> ${JSON.stringify({ scoped: afterDelete.length, global: globalsLeft.map((notice) => notice.code) })}`,
  );
  check(
    "18.6 删掉这一段会话：挂在它名下的通知跟着没，全局的那几条一条不少（它们是两件不同的事）",
    afterDelete.length === 0 &&
      globalsLeft.length === 2 &&
      !globalsLeft.some((notice) => notice.id === leaving.id),
    "no session notice left and both global ones still there",
    JSON.stringify({
      scoped: afterDelete.length,
      global: globalsLeft.map((notice) => notice.code),
    }),
  );

  watching.kill();
  await sleep(50);
  reading.store.close();

  await rm(GUARD_ROOT, { recursive: true, force: true });
  await mkdir(GUARD_PROJECT_DIR, { recursive: true });
  guardFake = await startFake({ port: 0, reply: { content: "好" } });
  await writeGuardRoot(guardFake.url, GUARD_LINE);

  hostO = startHost(guardFake.url, GUARD_ROOT);
  const urlO = await hostO.url;
  console.log(`host O ${urlO} (data root ${GUARD_ROOT})`);
  const wsClientO = wsClientOf(urlO, GUARD_ROOT);
  stops.push(() => wsClientO.close());
  const clientO = createTRPCClient({ links: [wsLink({ client: wsClientO })] });
  const projectO = await clientO["workspace.ensure"].mutate({ cwd: GUARD_PROJECT_DIR });
  const bornO = await clientO["session.create"].mutate({
    workspaceId: projectO.workspace.id,
    agentId: GUARD_AGENT_ID,
  });
  const sessionO = bornO.session.id;

  await clientO["session.rename"].mutate({ sessionId: sessionO, name: "第十九段的那一段" });
  await clientO["session.wake"].mutate({ sessionId: sessionO });
  const guardStream = subscribeUpdates(clientO, sessionO);
  await guardStream.until(
    () => guardStream.updates.length > 0,
    "the snapshot frame of the guarded session",
  );

  await clientO["session.push"].mutate({ sessionId: sessionO, content: "第一句" });
  await guardStream.until(
    () => turnEnd(guardStream.updates, 0) >= 0,
    "the first turn of the guarded session",
  );
  const requestsAfterFirst = guardFake.requests.length;
  check(
    "19.0 第一轮照常跑完：假端点收到 1 次请求，这一轮以一个带结束原因的 idle 收尾（硬线要等这一轮的回话才有得判）",
    requestsAfterFirst === 1 && turnEnd(guardStream.updates, 0) >= 0,
    "one request and a finished first turn",
    JSON.stringify({ requests: requestsAfterFirst, end: turnEnd(guardStream.updates, 0) }),
  );

  const framesBeforeGuard = guardStream.updates.length;
  await clientO["session.push"].mutate({ sessionId: sessionO, content: "第二句" });
  await guardStream.until(
    () =>
      guardStream.updates
        .slice(framesBeforeGuard)
        .some((update) => update.sessionUpdate === "_notice"),
    "the _notice frame of the crossed line",
  );
  const guardFrame = guardStream.updates
    .slice(framesBeforeGuard)
    .find((update) => update.sessionUpdate === "_notice");
  await staysQuiet(
    () => guardFake.requests.length > requestsAfterFirst,
    "a request while the guard line is crossed",
    600,
  );
  const guardHistory = (await clientO["session.history"].query({ sessionId: sessionO })).messages;
  const guardNotices = (await clientO["notice.list"].query({ sessionId: sessionO })).notices;
  console.log(
    `guard blocked -> ${JSON.stringify({ requests: guardFake.requests.length, roles: guardHistory.map((entry) => entry.role), notices: guardNotices.map((notice) => notice.code) })}`,
  );
  check(
    "19.1 21 ≥ 10：假端点 0 请求，历史里没有新的回话（最后一条仍是那句 user），notice.list 有一条 permanent 的 guard_blocked",
    guardFake.requests.length === requestsAfterFirst &&
      guardHistory.at(-1)?.role === "user" &&
      textOf(guardHistory.at(-1)) === "第二句" &&
      guardHistory.filter((entry) => entry.role === "assistant").length === 1 &&
      guardNotices.length === 1 &&
      guardNotices[0].code === "guard_blocked" &&
      guardNotices[0].durationMs === null &&
      guardNotices[0].sessionId === sessionO &&
      guardNotices[0].message.includes("输入用了 21 tokens") &&
      guardNotices[0].message.includes("防护阈值 10"),
    "no request, no new reply and one permanent guard_blocked notice carrying both numbers",
    JSON.stringify({
      requests: guardFake.requests.length,
      last: guardHistory.at(-1)?.role,
      notices: guardNotices.map(noticeShape),
    }),
  );

  check(
    "19.2 撞线那条通知从订阅上出去：一片 _notice，载荷与 notice.list 里那一条逐字相同",
    guardFrame !== undefined &&
      guardFrame.sessionUpdate === "_notice" &&
      guardFrame.notice.sessionId === sessionO &&
      JSON.stringify(noticeShape(guardFrame.notice)) ===
        JSON.stringify(noticeShape(guardNotices[0])),
    "a _notice frame carrying the same row notice.list returns",
    JSON.stringify({ frame: guardFrame, listed: guardNotices.map(noticeShape) }),
  );

  await stopHost(hostO);
  hostO2 = startHost(guardFake.url, GUARD_ROOT);
  const urlO2 = await hostO2.url;
  console.log(`host O2 ${urlO2} (data root ${GUARD_ROOT})`);
  const wsClientO2 = wsClientOf(urlO2, GUARD_ROOT);
  stops.push(() => wsClientO2.close());
  const clientO2 = createTRPCClient({ links: [wsLink({ client: wsClientO2 })] });
  await clientO2["session.wake"].mutate({ sessionId: sessionO });
  await waitFor("the retried sentence to settle (denied by the same line)", async () => {
    const listed = await clientO2["session.list"].query({ workspaceId: projectO.workspace.id });
    const view = listed.sessions.find((one) => one.id === sessionO);
    return view !== undefined && view.state === "idle" && view.queued === 0;
  });
  const retriedNotices = (await clientO2["notice.list"].query({ sessionId: sessionO })).notices;
  check(
    "19.3 换一台宿主、线还在地下：唤醒重试那一句又撞同一对数字，账上仍然只有原来那一条 guard_blocked（不刷第二条）",
    retriedNotices.length === 1 &&
      retriedNotices[0].id === guardNotices[0].id &&
      guardFake.requests.length === 1,
    "one guard_blocked notice (the same row) and still one request in total",
    JSON.stringify({
      notices: retriedNotices.map(noticeShape),
      requests: guardFake.requests.length,
    }),
  );

  await stopHost(hostO2);
  await writeGuardRoot(guardFake.url, GUARD_LINE_RAISED);
  hostP = startHost(guardFake.url, GUARD_ROOT);
  const urlP = await hostP.url;
  console.log(`host P ${urlP} (data root ${GUARD_ROOT})`);
  const wsClientP = wsClientOf(urlP, GUARD_ROOT);
  stops.push(() => wsClientP.close());
  const clientP = createTRPCClient({ links: [wsLink({ client: wsClientP })] });
  await clientP["session.wake"].mutate({ sessionId: sessionO });
  const raisedStream = subscribeUpdates(clientP, sessionO);
  await raisedStream.until(
    () => raisedStream.updates.length > 0,
    "the snapshot frame after the line was raised",
  );

  const repliedSince = async (from) => {
    const requests = guardFake.requests.length;
    if (requests <= from) return undefined;
    const history = (await clientP["session.history"].query({ sessionId: sessionO })).messages;
    return history.at(-1)?.role === "assistant" ? requests : undefined;
  };
  const restoredRequests = await waitFor(
    "the restored turn to answer the sentence the guard had blocked",
    () => repliedSince(requestsAfterFirst),
  );
  const restoredHistory = (await clientP["session.history"].query({ sessionId: sessionO }))
    .messages;
  check(
    "19.4 把线调到 1_000_000（用量 21 在线下）之后那一句被拦下的照常跑完：唤醒那一轮就把它答了（假端点从 1 次变 2 次），回话进了历史",
    restoredRequests === requestsAfterFirst + 1 &&
      restoredHistory.at(-1)?.role === "assistant" &&
      textOf(restoredHistory.at(-1)) === "好",
    "one more request and the reply in the history",
    JSON.stringify({
      requests: restoredRequests,
      last: textOf(restoredHistory.at(-1)),
    }),
  );

  await clientP["session.push"].mutate({ sessionId: sessionO, content: "第三句" });
  const raisedRequests = await waitFor("the pushed sentence to be answered", () =>
    repliedSince(restoredRequests),
  );
  const raisedHistory = (await clientP["session.history"].query({ sessionId: sessionO })).messages;
  console.log(
    `guard raised -> ${JSON.stringify({ requests: guardFake.requests.length, last: textOf(raisedHistory.at(-1)) })}`,
  );
  check(
    "19.5 同一段会话接着说话照常跑完：第三句也拿到回执（假端点再 +1），历史里只出现一次、末条是那句回话",
    raisedRequests === restoredRequests + 1 &&
      raisedHistory.at(-1)?.role === "assistant" &&
      textOf(raisedHistory.at(-1)) === "好" &&
      raisedHistory.filter((message) => message.role === "user" && textOf(message) === "第三句")
        .length === 1,
    "one more request and the reply in the history",
    JSON.stringify({
      requests: raisedRequests,
      last: textOf(raisedHistory.at(-1)),
    }),
  );

  await rm(INBOX_ROOT, { recursive: true, force: true });
  await mkdir(INBOX_PROJECT_DIR, { recursive: true });
  inboxFake = await startFake({ port: 0, reply: { content: "好" } });
  await writeInboxRoot(inboxFake.url);

  hostQ = startHost(inboxFake.url, INBOX_ROOT);
  const urlQ = await hostQ.url;
  console.log(`host Q ${urlQ} (data root ${INBOX_ROOT})`);
  const wsClientQ = wsClientOf(urlQ, INBOX_ROOT);
  stops.push(() => wsClientQ.close());
  const clientQ = createTRPCClient({ links: [wsLink({ client: wsClientQ })] });
  const projectQ = await clientQ["workspace.ensure"].mutate({ cwd: INBOX_PROJECT_DIR });
  const bornQ = await clientQ["session.create"].mutate({ workspaceId: projectQ.workspace.id });
  const sessionQ = bornQ.session.id;

  await clientQ["session.rename"].mutate({ sessionId: sessionQ, name: "第二十段的那一段" });
  await clientQ["session.wake"].mutate({ sessionId: sessionQ });
  const inboxStream = subscribeUpdates(clientQ, sessionQ);
  await inboxStream.until(
    () => inboxStream.updates.length > 0,
    "the snapshot frame of the inbox session",
  );

  inboxFake.hold(true);
  const heldBefore = inboxFake.requests.length;
  await clientQ["session.push"].mutate({ sessionId: sessionQ, content: "卡住的那一句" });
  await waitFor(
    "the held turn to reach the endpoint",
    () => inboxFake.requests.length > heldBefore || undefined,
  );
  await clientQ["session.push"].mutate({
    sessionId: sessionQ,
    content: "别人寄来的话",
    priority: "high",
    source: "cron",
  });
  await clientQ["session.push"].mutate({
    sessionId: sessionQ,
    content: "后台回来的结果",
    priority: "low",
    source: "git-hook",
  });

  const queuedView = await clientQ["session.inbox"].query({ sessionId: sessionQ });
  console.log(`session.inbox (a turn is held) -> ${JSON.stringify(queuedView.entries)}`);
  check(
    "20.1 一轮卡着时投两句：session.inbox 列出两条，priority 分别是 high 与 low，来源是内核那三态对象（给的那串标签原样落），正文也跟着条目走",
    queuedView.entries.length === 2 &&
      queuedView.entries[0].priority === "high" &&
      queuedView.entries[0].source?.kind === "system" &&
      queuedView.entries[0].source?.label === "cron" &&
      textOf(queuedView.entries[0]) === "别人寄来的话" &&
      queuedView.entries[1].priority === "low" &&
      queuedView.entries[1].source?.kind === "system" &&
      queuedView.entries[1].source?.label === "git-hook" &&
      textOf(queuedView.entries[1]) === "后台回来的结果" &&
      queuedView.entries.every((entry) => typeof entry.createdAt === "number"),
    "two entries with high/cron then low/git-hook, each carrying its own body",
    JSON.stringify(queuedView.entries),
  );

  const releaseFrom = inboxStream.updates.length;
  inboxFake.hold(false);
  await inboxStream.until(
    () => turnEnd(inboxStream.updates, releaseFrom) >= 0,
    "the held turn to end",
  );
  await waitFor("both queued turns to run", async () => {
    const history = (await clientQ["session.history"].query({ sessionId: sessionQ })).messages;
    return history.at(-1)?.role === "assistant" ? true : undefined;
  });
  await waitFor("the queue to drain", async () => {
    const view = await clientQ["session.inbox"].query({ sessionId: sessionQ });
    return view.entries.length === 0 ? true : undefined;
  });
  const inboxRequests = inboxFake.requests.slice(heldBefore);
  const wireSaid = (request) =>
    (request.body?.messages ?? [])
      .filter((message) => message.role === "user")
      .map((message) =>
        typeof message.content === "string"
          ? message.content
          : (message.content ?? [])
              .map((block) => (block?.type === "text" ? block.text : ""))
              .join(""),
      );
  const saidOrders = inboxRequests.map(wireSaid);
  console.log(`inbox turns -> ${JSON.stringify(saidOrders)}`);

  const firstSaid = saidOrders[0] ?? [];
  const lastSaid = saidOrders.at(-1) ?? [];
  const urgentAt = lastSaid.findIndex((text) => text.includes("别人寄来的话"));
  const slowAt = lastSaid.findIndex((text) => text.includes("后台回来的结果"));
  check(
    "20.2 放流之后按队列次序跑：急档那句先被取走、缓档那句跟在它后面（缓档排在急档后面，不插队）",
    saidOrders.length >= 2 && firstSaid.length === 1 && urgentAt >= 0 && slowAt > urgentAt,
    "the urgent sentence taken before the slow one, both after the held turn",
    JSON.stringify(saidOrders),
  );

  await clientQ["session.gates"].mutate({ sessionId: sessionQ, outputPaused: true });
  await clientQ["session.push"].mutate({ sessionId: sessionQ, content: "排着的甲" });
  await clientQ["session.push"].mutate({ sessionId: sessionQ, content: "排着的乙" });
  const beforeClear = await clientQ["session.inbox"].query({ sessionId: sessionQ });
  const clearedLive = await clientQ["session.clearInbox"].mutate({ sessionId: sessionQ });
  const afterClear = await clientQ["session.inbox"].query({ sessionId: sessionQ });
  const clearedView = (
    await clientQ["session.list"].query({ workspaceId: projectQ.workspace.id })
  ).sessions.find((view) => view.id === sessionQ);
  console.log(
    `session.clearInbox -> ${JSON.stringify({ before: beforeClear.entries.length, cleared, after: afterClear.entries.length, state: clearedView?.state, queued: clearedView?.queued })}`,
  );
  check(
    "20.3 session.clearInbox 交回 {cleared: 2}：之后排队区空了，列表那一行的 queued 归 0、state 回到 idle（闸还关着）",
    beforeClear.entries.length === 2 &&
      clearedLive.cleared === 2 &&
      afterClear.entries.length === 0 &&
      clearedView?.queued === 0 &&
      clearedView?.state === "idle",
    "{cleared: 2} then an empty inbox and queued 0",
    JSON.stringify({
      before: beforeClear.entries.length,
      cleared: clearedLive.cleared,
      after: afterClear.entries.length,
      queued: clearedView?.queued,
      state: clearedView?.state,
    }),
  );
  await clientQ["session.continue"].mutate({ sessionId: sessionQ });

  await clientQ["session.gates"].mutate({ sessionId: sessionQ, outputPaused: true });
  await clientQ["session.push"].mutate({
    sessionId: sessionQ,
    content: "重启前投的急档",
    priority: "high",
    source: "cron",
  });
  await clientQ["session.push"].mutate({
    sessionId: sessionQ,
    content: "重启前投的缓档",
    priority: "low",
    source: "git-hook",
  });
  await stopHost(hostQ);

  hostR = startHost(inboxFake.url, INBOX_ROOT);
  const urlR = await hostR.url;
  console.log(`host R ${urlR} (data root ${INBOX_ROOT})`);
  const wsClientR = wsClientOf(urlR, INBOX_ROOT);
  stops.push(() => wsClientR.close());
  const clientR = createTRPCClient({ links: [wsLink({ client: wsClientR })] });

  const restored = await clientR["session.inbox"].query({ sessionId: sessionQ });
  console.log(
    `session.inbox (after a restart, no live session) -> ${JSON.stringify(restored.entries)}`,
  );
  check(
    "20.4 重启之后排队区还在，档位与来源跟着那一行回来：high 那个带着它的标签、low 那个也带着，不是一律变回急档",
    restored.entries.length === 2 &&
      restored.entries[0].priority === "high" &&
      restored.entries[0].source?.kind === "system" &&
      restored.entries[0].source?.label === "cron" &&
      restored.entries[1].priority === "low" &&
      restored.entries[1].source?.kind === "system" &&
      restored.entries[1].source?.label === "git-hook" &&
      textOf(restored.entries[1]) === "重启前投的缓档",
    "high/cron then low/git-hook after a restart, the slow one still carrying its body",
    JSON.stringify(restored.entries),
  );

  const clearedDead = await clientR["session.clearInbox"].mutate({ sessionId: sessionQ });
  const afterDead = await clientR["session.inbox"].query({ sessionId: sessionQ });
  console.log(
    `session.clearInbox (no live session) -> ${JSON.stringify({ cleared: clearedDead.cleared, left: afterDead.entries.length })}`,
  );
  check(
    "20.5 死会话上也真清得掉（账 2.12）：没有活物时 session.clearInbox 交回 2 条，排队区跟着空",
    clearedDead.cleared === 2 && afterDead.entries.length === 0,
    "{cleared: 2} and an empty inbox without a live session",
    JSON.stringify({ cleared: clearedDead.cleared, left: afterDead.entries.length }),
  );

  await rm(LEVELS_ROOT, { recursive: true, force: true });
  await mkdir(LEVELS_PROJECT_DIR, { recursive: true });
  levelsFake = await startFake({ port: 0, reply: { content: "好" } });
  await writeLevelsRoot(levelsFake.url);

  hostS = startHost(levelsFake.url, LEVELS_ROOT);
  const urlS = await hostS.url;
  console.log(`host S ${urlS} (data root ${LEVELS_ROOT})`);
  const wsClientS = wsClientOf(urlS, LEVELS_ROOT);
  stops.push(() => wsClientS.close());
  const clientS = createTRPCClient({ links: [wsLink({ client: wsClientS })] });
  const projectS = await clientS["workspace.ensure"].mutate({ cwd: LEVELS_PROJECT_DIR });
  const bornV = await clientS["session.create"].mutate({ workspaceId: projectS.workspace.id });
  const sessionV = bornV.session.id;
  await clientS["session.rename"].mutate({ sessionId: sessionV, name: "第二十一段的那一段" });
  await clientS["session.wake"].mutate({ sessionId: sessionV });

  const rowOfS = async () =>
    (await clientS["session.list"].query({ workspaceId: projectS.workspace.id })).sessions.find(
      (view) => view.id === sessionV,
    );

  const taken = await clientS["session.setModel"].mutate({
    sessionId: sessionV,
    modelId: LEVELS_MODEL,
    thinkingLevel: "high",
  });
  console.log(
    `session.setModel (legal level) -> ${JSON.stringify({ modelId: taken.session.modelId, thinkingLevel: taken.session.thinkingLevel })}`,
  );
  check(
    "21.1 合法的思考档位就地落行：modelId 与新档位一起写进那一行（不重建执行体）",
    taken.session.modelId === LEVELS_MODEL && taken.session.thinkingLevel === "high",
    'modelId "levels-model" with thinkingLevel "high"',
    JSON.stringify({ modelId: taken.session.modelId, thinkingLevel: taken.session.thinkingLevel }),
  );

  const refusedLevel = await failureOf(() =>
    clientS["session.setModel"].mutate({
      sessionId: sessionV,
      modelId: LEVELS_MODEL,
      thinkingLevel: "max",
    }),
  );
  const rowAfterRefusal = await rowOfS();
  console.log(
    `session.setModel (illegal level) -> ${JSON.stringify({ code: refusedLevel?.data?.hostCode, message: refusedLevel?.data?.hostMessage ?? refusedLevel?.message })}`,
  );
  const refusalSentence = refusedLevel?.data?.hostMessage ?? refusedLevel?.message ?? "";
  check(
    "21.2 这台模型没有的档位当场拒：invalid-params，句子把这个模型可选的几档列出来，那一行一个字没改",
    refusedLevel !== undefined &&
      refusedLevel.data?.hostCategory === "invalid-params" &&
      refusedLevel.data?.hostCode === "thinking-level-invalid" &&
      LEVELS.every((level) => refusalSentence.includes(level)) &&
      rowAfterRefusal?.thinkingLevel === "high",
    "invalid-params with the three legal levels listed and an unchanged row",
    JSON.stringify({ code: refusedLevel?.data?.hostCode, sentence: refusalSentence }),
  );

  const refusedPlain = await failureOf(() =>
    clientS["session.setModel"].mutate({
      sessionId: sessionV,
      modelId: PLAIN_MODEL,
      thinkingLevel: "low",
    }),
  );
  const rowAfterPlain = await rowOfS();
  console.log(
    `session.setModel (a model with no levels) -> ${JSON.stringify({ code: refusedPlain?.data?.hostCode, message: refusedPlain?.data?.hostMessage ?? refusedPlain?.message })}`,
  );
  check(
    "21.3 模型一档都没声明时任何档位都拒（不是静默收下）：invalid-params，那一行仍指着上一台模型",
    refusedPlain !== undefined &&
      refusedPlain.data?.hostCategory === "invalid-params" &&
      refusedPlain.data?.hostCode === "thinking-level-unavailable" &&
      (refusedPlain.data?.hostMessage ?? refusedPlain.message).includes("没有声明任何思考档位") &&
      rowAfterPlain?.modelId === LEVELS_MODEL &&
      rowAfterPlain.thinkingLevel === "high",
    "invalid-params and the row still on the previous model",
    JSON.stringify({ code: refusedPlain?.data?.hostCode, row: rowAfterPlain?.modelId }),
  );

  const switched = await clientS["session.setModel"].mutate({
    sessionId: sessionV,
    modelId: PLAIN_MODEL,
  });
  console.log(
    `session.setModel (a new model, no level) -> ${JSON.stringify({ modelId: switched.session.modelId, thinkingLevel: switched.session.thinkingLevel })}`,
  );
  check(
    "21.4 换模型而没在同一次里给档位：那一格清成 null（旧档位是上一台模型的事实，不带到新模型上）",
    switched.session.modelId === PLAIN_MODEL && switched.session.thinkingLevel === null,
    'modelId "plain-model" with thinkingLevel null',
    JSON.stringify({
      modelId: switched.session.modelId,
      thinkingLevel: switched.session.thinkingLevel,
    }),
  );

  levelsFake.hold(true);
  const heldBeforeS = levelsFake.requests.length;
  await clientS["session.push"].mutate({ sessionId: sessionV, content: "要关掉时正在跑的那一句" });
  await waitFor(
    "the turn to be held at the endpoint",
    () => levelsFake.requests.length > heldBeforeS || undefined,
  );
  await clientS["session.push"].mutate({ sessionId: sessionV, content: "排着的第一句" });
  await clientS["session.push"].mutate({ sessionId: sessionV, content: "排着的第二句" });
  const closingRow = await rowOfS();
  console.log(
    `session.list (a turn is held, two queued) -> ${JSON.stringify({ alive: closingRow?.alive, state: closingRow?.state, queued: closingRow?.queued })}`,
  );
  check(
    '21.5 关闭前的代价答得出来：列表那一行说 alive true、state "working"、queued 2（一条在途会被掐、排队那两句会作废）',
    closingRow?.alive === true && closingRow?.state === "working" && closingRow?.queued === 2,
    'alive true, state "working" and queued 2',
    JSON.stringify({
      alive: closingRow?.alive,
      state: closingRow?.state,
      queued: closingRow?.queued,
    }),
  );

  await clientS["session.close"].mutate({ sessionId: sessionV });
  const closedRow = await rowOfS();
  console.log(
    `session.list (after close) -> ${JSON.stringify({ alive: closedRow?.alive, state: closedRow?.state, queued: closedRow?.queued })}`,
  );
  check(
    "21.6 关掉之后那一行还在：alive 变 false、queued 归 0，state 那一格不出现（没活物不是「闲着」）",
    closedRow?.alive === false && closedRow?.queued === 0 && closedRow?.state === undefined,
    "alive false, queued 0 and no state",
    JSON.stringify({ alive: closedRow?.alive, state: closedRow?.state, queued: closedRow?.queued }),
  );

  await rm(WHOLE_ROOT, { recursive: true, force: true });
  await mkdir(WHOLE_PROJECT_DIR, { recursive: true });
  wholeFake = await startFake({
    port: 0,
    replies: [

      {
        reasoning: THOUGHT,
        toolCalls: [{ id: CALL_ID, name: CALL_NAME, arguments: CALL_ARGUMENTS }],
      },

      { content: "看完了，就这一句。" },
    ],

    reply: { content: HANDOFF_DOC },
  });
  await writeWholeRoot(wholeFake.url);

  hostT = startHost(wholeFake.url, WHOLE_ROOT);
  const urlT = await hostT.url;
  console.log(`host T ${urlT} (data root ${WHOLE_ROOT})`);
  const wsClientT = wsClientOf(urlT, WHOLE_ROOT);
  stops.push(() => wsClientT.close());
  const clientT = createTRPCClient({ links: [wsLink({ client: wsClientT })] });
  const projectT = await clientT["workspace.ensure"].mutate({ cwd: WHOLE_PROJECT_DIR });
  const bornT = await clientT["session.create"].mutate({ workspaceId: projectT.workspace.id });
  const wholeSession = bornT.session.id;

  await clientT["session.rename"].mutate({ sessionId: wholeSession, name: "第二十二段的那一段" });
  await clientT["session.wake"].mutate({ sessionId: wholeSession });
  const wholeStream = subscribeUpdates(clientT, wholeSession);
  await wholeStream.until(
    () => wholeStream.updates.length > 0,
    "the snapshot frame of the whole-message session",
  );

  await clientT["session.push"].mutate({ sessionId: wholeSession, content: "看一眼能不能调工具" });
  await wholeStream.until(
    () => turnEnd(wholeStream.updates, 0) !== undefined,
    "the whole-message turn to end",
  );

  const wholeEnd = turnEnd(wholeStream.updates, 0);
  const wholeFrames = wholeStream.updates.slice(0, wholeEnd + 1);

  const wholeMessages = wholeFrames
    .filter((update) => update.sessionUpdate === "agent_message")
    .map((update) => update.message);

  const calling = wholeMessages
    .filter((message) => message.role === "assistant" && (message.tool_calls?.length ?? 0) > 0)
    .at(-1);
  const call = calling?.tool_calls?.[0];
  let callArguments;
  try {
    callArguments = JSON.parse(call?.function?.arguments ?? "");
  } catch {
    callArguments = undefined;
  }
  check(
    "22.1 工具调用在整条帧上看得见：agent_message 的 message.tool_calls[0] 带着 name 与拼完的参数",
    call !== undefined &&
      call.id === CALL_ID &&
      call.function?.name === CALL_NAME &&
      callArguments !== undefined &&
      callArguments.path === CALL_ARGUMENTS.path,
    `a tool call "${CALL_NAME}" with id "${CALL_ID}" carrying {"path":"${CALL_ARGUMENTS.path}"}`,
    JSON.stringify(calling?.tool_calls),
  );

  const toolSaid = wholeMessages.filter((message) => message.role === "tool").at(-1);
  check(
    '22.2 工具结果以一个 agent_message 到：role 是 "tool"、tool_call_id 与那次调用相同、status 已定型',
    toolSaid !== undefined &&
      toolSaid.tool_call_id === CALL_ID &&
      toolSaid.status === "completed" &&
      textOf(toolSaid).length > 0,
    'an agent_message with role "tool", the call id, status "completed" and a body',
    JSON.stringify(toolSaid),
  );

  const thoughts = wholeFrames.filter((update) => update.sessionUpdate === "agent_thought_chunk");
  const thoughtText = thoughts.map((update) => update.content.text).join("");
  check(
    "22.3 推理那一路按序拼起来与剧本逐字相等：agent_thought_chunk 不止一片",
    thoughts.length >= 2 && thoughtText === THOUGHT,
    `two or more agent_thought_chunk joining to "${THOUGHT}"`,
    `${thoughts.length} thought chunks joining to "${thoughtText}"`,
  );

  const settledWhole = wholeMessages.at(-1);
  check(
    `22.4 定稿那条整条帧带 message.usage，total_tokens 与假端点缺省用量 ${DEFAULT_TOTAL_TOKENS} 一致`,
    settledWhole?.status === "completed" &&
      settledWhole?.usage?.total_tokens === DEFAULT_TOTAL_TOKENS,
    `a settled agent_message with usage.total_tokens ${DEFAULT_TOTAL_TOKENS}`,
    JSON.stringify({ status: settledWhole?.status, usage: settledWhole?.usage }),
  );

  const opened = await clientT["session.open"].query({ sessionId: wholeSession });
  console.log(
    `session.open -> ${JSON.stringify({
      sessionId: opened.session.sessionId,
      alive: opened.session.alive,
      handingOff: opened.session.handingOff,
      roles: opened.messages.map((message) => message.role),
      inbox: opened.inbox.length,
    })}`,
  );
  check(
    "22.5 session.open 一次答完三样：那一段的整行、整条消息（工具那条也在：它是从内存读的）、空排队区",
    opened.session.sessionId === wholeSession &&
      opened.session.alive === true &&
      opened.session.handingOff === false &&
      opened.messages.some((message) => message.role === "tool") &&
      opened.inbox.length === 0,
    `the session row of "${wholeSession}", its messages including the tool result, and an empty inbox`,
    JSON.stringify({ ids: opened.messages.map((message) => message.id) }),
  );

  const watchClient = wsClientOf(urlT, WHOLE_ROOT);
  stops.push(() => watchClient.close());
  const clientW = createTRPCClient({ links: [wsLink({ client: watchClient })] });
  const bornW = await clientW["session.create"].mutate({ workspaceId: projectT.workspace.id });
  const watchSession = bornW.session.id;
  const rows = subscribeRows(clientW);
  await rows.until(() => rows.frames.length > 0, "the snapshot frame of session.watch");

  const firstFrame = rows.frames[0];
  const snapRow =
    firstFrame.kind === "snapshot"
      ? firstFrame.sessions.find((row) => row.id === watchSession)
      : undefined;
  const listedRow = (await clientW["session.list"].query({})).sessions.find(
    (row) => row.id === watchSession,
  );
  check(
    "23.1 session.watch 第一片是 snapshot：含刚建的那一段，id / name / alive 与 session.list 那一行逐格相同",
    firstFrame.kind === "snapshot" &&
      snapRow !== undefined &&
      listedRow !== undefined &&
      snapRow.id === listedRow.id &&
      snapRow.name === listedRow.name &&
      snapRow.alive === listedRow.alive,
    `the session "${watchSession}" in the snapshot, with the id, name and alive of its session.list row`,
    JSON.stringify({
      kind: firstFrame.kind,
      snapshot: { id: snapRow?.id, name: snapRow?.name, alive: snapRow?.alive },
      listed: { id: listedRow?.id, name: listedRow?.name, alive: listedRow?.alive },
    }),
  );

  const liveName = "实时改过来的名字";
  await clientT["session.rename"].mutate({ sessionId: watchSession, name: liveName });
  await rows.until(
    () =>
      rows.frames.some((frame) => frame.kind === "changed" && frame.session.id === watchSession),
    "the changed frame of the renamed session",
  );
  const renamedRow = rows.frames
    .filter((frame) => frame.kind === "changed" && frame.session.id === watchSession)
    .at(-1)?.session;
  check(
    "23.2 另一条连接改名之后这条流上收到 changed，session.name 是新名字",
    renamedRow?.id === watchSession && renamedRow?.name === liveName,
    `a changed frame whose session carries the name "${liveName}"`,
    JSON.stringify({ id: renamedRow?.id, name: renamedRow?.name }),
  );

  const deleted = await clientT["session.delete"].mutate({ sessionId: watchSession });
  await rows.until(
    () => rows.frames.some((frame) => frame.kind === "removed" && frame.sessionId === watchSession),
    "the removed frame of the deleted session",
  );
  const removedFrame = rows.frames.find(
    (frame) => frame.kind === "removed" && frame.sessionId === watchSession,
  );
  check(
    "23.3 session.delete 之后这条流上收到 removed，sessionId 对得上",
    removedFrame?.sessionId === watchSession && deleted.sessions === 1,
    `a removed frame for "${watchSession}", and one deleted row`,
    JSON.stringify({ removed: removedFrame?.sessionId, sessions: deleted.sessions }),
  );

  const bornAgain = await clientT["session.create"].mutate({ workspaceId: projectT.workspace.id });
  const freshSession = bornAgain.session.id;
  await rows.until(
    () =>
      rows.frames.some((frame) => frame.kind === "changed" && frame.session.id === freshSession),
    "the changed frame of the freshly created session",
  );
  const bornRow = rows.frames.find(
    (frame) => frame.kind === "changed" && frame.session.id === freshSession,
  );
  check(
    "23.4 session.create 新的一段也上这条流：收到 changed（列表页要实时看见「多了一段」）",
    bornRow?.kind === "changed" && bornRow.session.id === freshSession,
    `a changed frame for the new session "${freshSession}"`,
    JSON.stringify({ changed: bornRow?.kind === "changed" ? bornRow.session.id : undefined }),
  );

  const rtSession = (await clientT["session.create"].mutate({ workspaceId: projectT.workspace.id }))
    .session.id;
  const rtName = "第二十三段的那一段";
  await clientT["session.rename"].mutate({ sessionId: rtSession, name: rtName });

  await clientT["session.wake"].mutate({ sessionId: rtSession });
  const wokenClient = wsClientOf(urlT, WHOLE_ROOT);
  stops.push(() => wokenClient.close());
  const clientW2 = createTRPCClient({ links: [wsLink({ client: wokenClient })] });
  const wokenRows = subscribeRows(clientW2);
  await wokenRows.until(() => wokenRows.frames.length > 0, "the snapshot frame of a woken session");
  const wokenSnap =
    wokenRows.frames[0].kind === "snapshot"
      ? wokenRows.frames[0].sessions.find((row) => row.id === rtSession)
      : undefined;
  console.log(
    `session.watch (snapshot) -> ${JSON.stringify({
      alive: wokenSnap?.alive,
      state: wokenSnap?.state,
      queued: wokenSnap?.queued,
    })}`,
  );
  check(
    "23.5 session.watch 的快照带活物：叫醒之后再订阅，快照里那一行 alive 是 true、state 有值",
    wokenSnap?.alive === true && wokenSnap?.state !== undefined,
    `alive true and a state on the snapshot row of "${rtSession}"`,
    JSON.stringify({ alive: wokenSnap?.alive, state: wokenSnap?.state }),
  );

  const stateFrom = rows.frames.length;
  await clientT["session.push"].mutate({ sessionId: rtSession, content: "跑一轮看看状态那一格" });
  await rows.until(
    () =>
      changedAt(rows.frames, stateFrom, rtSession, (row) => row.state === "working") !== undefined,
    "the changed frame saying the session is working",
  );
  const workingAt = changedAt(rows.frames, stateFrom, rtSession, (row) => row.state === "working");
  await rows.until(
    () =>
      changedAt(rows.frames, workingAt + 1, rtSession, (row) => row.state === "idle") !== undefined,
    "the changed frame saying the session is idle again",
  );
  const idleAt = changedAt(rows.frames, workingAt + 1, rtSession, (row) => row.state === "idle");
  console.log(
    `session.watch (state) -> ${JSON.stringify({
      workingAt,
      working: rows.frames[workingAt]?.session.state,
      idleAt,
      idle: rows.frames[idleAt]?.session.state,
    })}`,
  );
  check(
    '23.6 运行态上流：投一句之后先收到 state 是 "working" 的 changed，这一轮跑完之后再收到一片 state 回到 "idle"',
    rows.frames[workingAt]?.session.state === "working" &&
      idleAt !== undefined &&
      idleAt > workingAt &&
      rows.frames[idleAt]?.session.state === "idle",
    'a changed frame with state "working", then a later one with state "idle"',
    JSON.stringify({
      working: rows.frames[workingAt]?.session.state,
      idle: rows.frames[idleAt]?.session.state,
      workingAt,
      idleAt,
    }),
  );

  await clientT["session.gates"].mutate({ sessionId: rtSession, outputPaused: true });
  const queuedFrom = rows.frames.length;
  await clientT["session.push"].mutate({
    sessionId: rtSession,
    content: "排着的甲",
    priority: "low",
  });
  await clientT["session.push"].mutate({
    sessionId: rtSession,
    content: "排着的乙",
    priority: "low",
  });
  await rows.until(
    () => changedRowOf(rows.frames, queuedFrom, rtSession, (row) => row.queued === 2) !== undefined,
    "the changed frame saying two messages are queued",
  );
  const queuedRow = changedRowOf(rows.frames, queuedFrom, rtSession, (row) => row.queued === 2);

  const queuedWasZero =
    changedAt(rows.frames, 0, rtSession, (row) => row.queued === 0) !== undefined;
  console.log(
    `session.watch (queued) -> ${JSON.stringify({
      queued: queuedRow?.queued,
      state: queuedRow?.state,
      queuedWasZero,
    })}`,
  );
  check(
    "23.7 排队条数上流：输出闸关着时投两句缓档，changed 那一行的 queued 从 0 变成 2（那一格是条数；state 那一格同时也是 pending —— 还有输入没被取走）",
    queuedRow?.queued === 2 && queuedWasZero && queuedRow.state === "pending",
    "queued 0 before the two pushes, then a changed frame with queued 2 while the session reports pending",
    JSON.stringify({ queued: queuedRow?.queued, state: queuedRow?.state, queuedWasZero }),
  );

  await clientT["session.clearInbox"].mutate({ sessionId: rtSession });
  await clientT["session.continue"].mutate({ sessionId: rtSession });

  const rtRow = (await clientT["session.list"].query({})).sessions.find(
    (row) => row.id === rtSession,
  );
  const archiveFrom = rows.frames.length;
  await clientT["handoff.start"].mutate({ sessionId: rtSession, mode: "summary", kind: "swap" });
  await rows.until(
    () =>
      rows.frames
        .slice(archiveFrom)
        .some((frame) => frame.kind === "changed" && frame.session.nameSource === "handoff"),
    "the changed frame of the archived session",
  );

  await waitFor("the handoff trip to finish", async () => {
    const status = await clientT["handoff.status"].query({ sessionId: rtSession });
    return status.handingOff === false ? true : undefined;
  });
  const archivedRow = rows.frames
    .slice(archiveFrom)
    .filter((frame) => frame.kind === "changed" && frame.session.nameSource === "handoff")
    .at(-1)?.session;
  console.log(
    `session.watch (archived) -> ${JSON.stringify({
      id: archivedRow?.id,
      name: archivedRow?.name,
      nameSource: archivedRow?.nameSource,
      lineage: archivedRow?.lineage,
      original: { id: rtSession, name: rtRow?.name, lineage: rtRow?.lineage },
    })}`,
  );

  check(
    '23.8 换手换出来的存档行也上这条流：changed 那一行的 id 是新的，name 与 lineage 照抄原会话，nameSource 是 "handoff"',
    archivedRow !== undefined &&
      archivedRow.id !== rtSession &&
      archivedRow.name === rtRow?.name &&
      archivedRow.lineage === rtRow?.lineage &&
      archivedRow.nameSource === "handoff",
    `a changed frame for a new row named "${rtName}" with the lineage of "${rtSession}" and nameSource "handoff"`,
    JSON.stringify({ id: archivedRow?.id, name: archivedRow?.name, lineage: archivedRow?.lineage }),
  );

  const renamedLiveName = "改过名字的那一段";
  const renamedLiveFrom = rows.frames.length;
  await clientT["session.rename"].mutate({ sessionId: rtSession, name: renamedLiveName });
  await rows.until(
    () =>
      changedRowOf(
        rows.frames,
        renamedLiveFrom,
        rtSession,
        (row) => row.name === renamedLiveName,
      ) !== undefined,
    "the changed frame of the renamed live session",
  );
  const renamedLiveRow = changedRowOf(
    rows.frames,
    renamedLiveFrom,
    rtSession,
    (row) => row.name === renamedLiveName,
  );
  console.log(
    `session.watch (renamed live) -> ${JSON.stringify({
      id: renamedLiveRow?.id,
      name: renamedLiveRow?.name,
      alive: renamedLiveRow?.alive,
      state: renamedLiveRow?.state,
    })}`,
  );
  check(
    "23.9 改名一段活着的会话：changed 那一行 alive 仍是 true（这一片不再把活物吞掉）",
    renamedLiveRow?.alive === true && renamedLiveRow.name === renamedLiveName,
    `a changed frame with the name "${renamedLiveName}" and alive true`,
    JSON.stringify({
      id: renamedLiveRow?.id,
      name: renamedLiveRow?.name,
      alive: renamedLiveRow?.alive,
    }),
  );

  const gatesFrom = rows.frames.length;
  await clientT["session.gates"].mutate({ sessionId: rtSession, outputPaused: true });
  await rows.until(
    () =>
      changedAt(rows.frames, gatesFrom, rtSession, (row) => row.outputPaused === true) !==
      undefined,
    "the changed frame saying the output gate of the session is closed",
  );
  const gateClosedAt = changedAt(
    rows.frames,
    gatesFrom,
    rtSession,
    (row) => row.outputPaused === true,
  );
  const gateClosedRow = rows.frames[gateClosedAt]?.session;
  await clientT["session.continue"].mutate({ sessionId: rtSession });
  await rows.until(
    () =>
      changedAt(rows.frames, gateClosedAt + 1, rtSession, (row) => row.outputPaused === false) !==
      undefined,
    "the changed frame saying the output gate of the session is open again",
  );
  const gateOpenAt = changedAt(
    rows.frames,
    gateClosedAt + 1,
    rtSession,
    (row) => row.outputPaused === false,
  );
  const gateOpenRow = rows.frames[gateOpenAt]?.session;
  console.log(
    `session.watch (gates) -> ${JSON.stringify({
      closedAt: gateClosedAt,
      closed: gateClosedRow?.outputPaused,
      openAt: gateOpenAt,
      open: gateOpenRow?.outputPaused,
    })}`,
  );
  check(
    "23.10 两道闸上流：session.gates 关输出闸时 changed 那一行 outputPaused 是 true，session.continue 之后再来一片 outputPaused 是 false",
    gateClosedRow?.outputPaused === true &&
      gateOpenAt !== undefined &&
      gateOpenAt > gateClosedAt &&
      gateOpenRow?.outputPaused === false,
    "a changed frame with outputPaused true, then a later one with outputPaused false",
    JSON.stringify({
      closed: gateClosedRow?.outputPaused,
      open: gateOpenRow?.outputPaused,
      closedAt: gateClosedAt,
      openAt: gateOpenAt,
    }),
  );

  const removalFrom = rows.frames.length;
  const removedLive = await clientT["session.delete"].mutate({ sessionId: rtSession });
  await rows.until(
    () =>
      rows.frames
        .slice(removalFrom)
        .some((frame) => frame.kind === "removed" && frame.sessionId === rtSession),
    "the removed frame of the deleted live session",
  );
  const removedCount = () =>
    rows.frames
      .slice(removalFrom)
      .filter((frame) => frame.kind === "removed" && frame.sessionId === rtSession).length;
  await staysQuiet(() => removedCount() > 1, "a second removed frame of the same session", 1500);
  console.log(
    `session.watch (removed once) -> ${JSON.stringify({
      removed: removedCount(),
      sessions: removedLive.sessions,
    })}`,
  );
  check(
    "23.11 删掉一段活着的会话：这条流上为它只发了一片 removed（活物收尾与摘表那几声不再各发一片「它没了」）",
    removedCount() === 1 && removedLive.sessions === 1,
    "exactly one removed frame for the deleted live session",
    JSON.stringify({ removed: removedCount(), sessions: removedLive.sessions }),
  );

  const beforeRestart = await clientT["session.history"].query({ sessionId: wholeSession });
  const toolBefore = beforeRestart.messages.filter(
    (message) => message.role === "tool" && message.tool_call_id === CALL_ID,
  );
  await stopHost(hostT);
  hostT = startHost(wholeFake.url, WHOLE_ROOT);
  const urlT2 = await hostT.url;
  console.log(`host T restarted ${urlT2} (same data root ${WHOLE_ROOT})`);
  const wsClientU = wsClientOf(urlT2, WHOLE_ROOT);
  stops.push(() => wsClientU.close());
  const clientU = createTRPCClient({ links: [wsLink({ client: wsClientU })] });
  const afterRestart = await clientU["session.history"].query({ sessionId: wholeSession });
  const toolAfter = afterRestart.messages.filter((message) => message.role === "tool");
  console.log(
    `session.history (after restart) -> ${JSON.stringify({
      roles: afterRestart.messages.map((message) => message.role),
      toolCallIds: toolAfter.map((message) => message.tool_call_id),
      content: toolAfter.map((message) => textOf(message)),
    })}`,
  );
  check(
    "24.1 关掉宿主再起一台之后 session.history 里仍有那条 tool 消息：tool_call_id 与 content 与本轮跑出来的一致",
    toolAfter.length === 1 &&
      toolAfter[0].tool_call_id === CALL_ID &&
      toolSaid !== undefined &&
      textOf(toolAfter[0]) === textOf(toolSaid),
    `one tool message carrying the call id "${CALL_ID}" and the body of this run`,
    JSON.stringify({ toolAfter: toolAfter.length, ids: toolAfter.map((m) => m.tool_call_id) }),
  );
  check(
    "24.2 那条工具消息在库里的行数与重启前内存那份的条数一致：同一条没有被写两遍",
    toolAfter.length === toolBefore.length,
    `${toolBefore.length} tool message(s) in the ledger, as many as in memory`,
    `${toolAfter.length} in the ledger, ${toolBefore.length} in memory`,
  );
} catch (cause) {
  failures.push("the run did not finish");
  console.log(`FAIL the run did not finish: ${describe(cause)}`);
} finally {
  for (const stop of stops) stop();
  await stopHost(host);
  await stopHost(hostB);
  await stopHost(hostC);
  await stopHost(hostD);
  await stopHost(hostE);
  await stopHost(hostF);
  await stopHost(hostG);
  await stopHost(hostH);
  await stopHost(hostI);
  await stopHost(hostJ);
  await stopHost(hostK);
  await stopHost(hostM);
  await stopHost(hostN);
  await stopHost(hostO);
  await stopHost(hostO2);
  await stopHost(hostP);
  await stopHost(hostQ);
  await stopHost(hostR);
  await stopHost(hostS);
  await stopHost(hostT);
  if (titleFake !== undefined) await titleFake.close();
  if (assetFake !== undefined) await assetFake.close();
  if (stateFake !== undefined) await stateFake.close();
  if (noticeFake !== undefined) await noticeFake.close();
  if (guardFake !== undefined) await guardFake.close();
  if (inboxFake !== undefined) await inboxFake.close();
  if (levelsFake !== undefined) await levelsFake.close();
  if (wholeFake !== undefined) await wholeFake.close();
  if (fake !== undefined) await fake.close();
}

if (failures.length > 0) {
  console.log(`failed: ${failures.join(" | ")}`);
  process.exitCode = 1;
} else {
  console.log("all twenty-four checks passed");
}
