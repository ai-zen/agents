import { spawn } from "node:child_process";
import { cp, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { pathsFor } from "../packages/sdk/dist/host/paths.js";
import { writeCatalog } from "./catalog.mjs";
import { startFake } from "./fake.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = resolve(REPO_ROOT, "packages/host/dist/cli.js");
const DATA_ROOT = "/tmp/vslice-root-acp";

const PATHS = pathsFor(DATA_ROOT);
const PROJECT_DIR = resolve(DATA_ROOT, "proj");
const REPLY = "你好，这是第一句。";
const KEY = "acp-smoke-idempotency-key";

const STEP_TIMEOUT_MS = 20000;

const POLL_MS = 20;

const failures = [];

function check(name, ok, want, got) {
  if (ok) {
    console.log(`ok   ${name}`);
    return;
  }
  failures.push(name);
  console.log(`FAIL ${name} want=${want} got=${got}`);
}

function describe(cause) {
  if (cause instanceof Error) return cause.message;
  if (cause !== null && typeof cause === "object" && typeof cause.message === "string") {
    return `${cause.message} (code ${String(cause.code)})`;
  }
  return String(cause);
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

function runCli(args, script = CLI) {
  const child = spawn(process.execPath, [script, ...args], {
    cwd: REPO_ROOT,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  return new Promise((resolveRun) => {
    child.once("exit", (code) => resolveRun({ code, stdout, stderr }));
  });
}

function startAgent() {
  const child = spawn(process.execPath, [CLI, "acp", "--ai-zen-dir", DATA_ROOT], {
    cwd: REPO_ROOT,
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));

  const updates = [];
  const troubles = [];

  const waiting = new Map();
  let nextId = 1;

  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      troubles.push(`stdout carries a line that is not JSON: ${JSON.stringify(line)}`);
      return;
    }
    if (message.method === "session/update") {
      updates.push(message.params);
      return;
    }
    const pending = waiting.get(message.id);
    if (pending === undefined) return;
    waiting.delete(message.id);
    if (message.error !== undefined) pending.fail(message.error);
    else pending.deliver(message.result);
  });

  const exited = new Promise((resolveExit) => {
    child.once("exit", (code, signal) => {

      for (const pending of waiting.values()) {
        pending.fail(new Error(`the agent exited (${signal ?? `code ${String(code)}`})`));
      }
      waiting.clear();
      resolveExit({ code, signal });
    });
  });

  return {
    child,
    updates,
    troubles,
    exited,
    request(method, params) {
      const id = nextId;
      nextId += 1;
      return new Promise((deliver, fail) => {
        waiting.set(id, { deliver, fail });
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    },
    notify(method, params) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    },

    async until(predicate, what) {
      const deadline = Date.now() + STEP_TIMEOUT_MS;
      for (;;) {
        if (troubles.length > 0) throw new Error(troubles[0]);
        if (predicate()) return;
        if (Date.now() >= deadline) {
          throw new Error(`nothing met "${what}" within ${STEP_TIMEOUT_MS}ms`);
        }
        await sleep(POLL_MS);
      }
    },
  };
}

function turnEnd(updates, from) {
  for (let at = from; at < updates.length; at += 1) {
    const update = updates[at].update;
    if (
      update.sessionUpdate === "state_update" &&
      update.state === "idle" &&
      update.stopReason !== undefined
    ) {
      return at;
    }
  }
  return -1;
}

async function stopLeftovers() {
  let recorded;
  try {
    recorded = JSON.parse(await readFile(PATHS.hostFile, "utf8"));
  } catch {
    return;
  }
  try {
    process.kill(recorded.pid, "SIGTERM");
  } catch {
    return;
  }
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      process.kill(recorded.pid, 0);
    } catch {
      return;
    }
    await sleep(POLL_MS);
  }
}

let fake;
let agent;

try {
  await stopLeftovers();
  await rm(DATA_ROOT, { recursive: true, force: true });
  await mkdir(PROJECT_DIR, { recursive: true });

  fake = await startFake({ port: 0, reply: { content: REPLY } });
  console.log(`fake endpoint ${fake.url}`);

  writeCatalog(DATA_ROOT, {
    endpoint: {
      id: "acp-smoke-endpoint",
      name: "ACP smoke fake endpoint",
      apiKey: "acp-smoke",
      baseUrl: fake.url,
      description: "The fake endpoint of this run",
    },
    models: [
      {
        id: "fake-model",
        name: "fake-model",
        endpointId: "acp-smoke-endpoint",
        modelName: "fake-model",
        family: "chat-completions",
        vision: false,
      },
    ],
    settings: { defaultModel: "fake-model" },
  });

  agent = startAgent();

  const hello = await agent.request("initialize", {
    protocolVersion: 2,
    capabilities: {},
    info: { name: "acp-smoke", version: "0" },
  });
  console.log(`initialize -> ${JSON.stringify(hello)}`);
  check(
    "1 initialize 交回 protocolVersion 2、capabilities.session 在、没有 authMethods 与 configOptions",
    hello.protocolVersion === 2 &&
      typeof hello.capabilities?.session === "object" &&
      hello.capabilities.session !== null &&
      hello.authMethods === undefined &&
      hello.configOptions === undefined,
    "{ protocolVersion: 2, capabilities: { session: {} } } and no authMethods, no configOptions",
    JSON.stringify(hello),
  );

  const relative = await failureOf(() =>
    agent.request("session/new", { cwd: "proj/relative", mcpServers: [] }),
  );
  console.log(`session/new (relative) -> ${JSON.stringify(relative)}`);
  check(
    "2 session/new 用相对路径被拒：-32602",
    relative?.code === -32602,
    "code -32602",
    JSON.stringify(relative),
  );

  const created = await agent.request("session/new", { cwd: PROJECT_DIR, mcpServers: [] });
  const sessionId = created.sessionId;
  console.log(`session/new -> ${JSON.stringify(created)}`);
  check(
    "3 session/new 用绝对路径交回一段会话的 sessionId",
    typeof sessionId === "string" && sessionId.length > 0,
    "a non-empty sessionId",
    JSON.stringify(created),
  );

  const said = await agent.request("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text: "说一句话" }],
    idempotencyKey: KEY,
  });
  console.log(`session/prompt -> ${JSON.stringify(said)}`);
  check(
    "4.1 session/prompt 交回这条用户消息的 messageId",
    typeof said.messageId === "string" && said.messageId.length > 0,
    "a non-empty messageId",
    JSON.stringify(said),
  );

  const repeated = await agent.request("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text: "说一句话" }],
    idempotencyKey: KEY,
  });
  console.log(`session/prompt (same key) -> ${JSON.stringify(repeated)}`);
  check(
    "4.2 同一把幂等键重投同一句，交回同一个 messageId（键原样带到了宿主那一侧）",
    repeated.messageId === said.messageId,
    `messageId "${said.messageId}"`,
    JSON.stringify(repeated),
  );

  const firstStart = agent.updates.findIndex(
    (frame) => frame.update.sessionUpdate === "user_message",
  );
  await agent.until(() => turnEnd(agent.updates, firstStart) >= 0, "the first turn to end");
  const firstEnd = turnEnd(agent.updates, firstStart);
  const turn = agent.updates.slice(firstStart, firstEnd + 1).map((frame) => frame.update);
  console.log(`segment -> ${JSON.stringify(turn)}`);

  const head = turn[0];
  check(
    "5.1 这一段的第一条是 user_message，messageId 与投递交回的那个相同，正文是 ACP 那一格：一段文字块",
    head !== undefined &&
      head.sessionUpdate === "user_message" &&
      head.messageId === said.messageId &&
      head.content?.length === 1 &&
      head.content[0].type === "text" &&
      head.content[0].text === "说一句话",
    `one user_message with messageId "${said.messageId}" and one text block "说一句话"`,
    JSON.stringify(head),
  );

  const chunks = turn.filter((update) => update.sessionUpdate === "agent_message_chunk");
  const streamed = chunks.map((update) => update.content.text).join("");
  check(
    "5.2 至少两条 agent_message_chunk，按序拼起来与假端点的正文逐字相等",
    chunks.length >= 2 && streamed === REPLY,
    `two or more agent_message_chunk joining to "${REPLY}"`,
    `${chunks.length} chunks joining to "${streamed}"`,
  );

  const messages = turn.filter((update) => update.sessionUpdate === "agent_message");
  const last = messages[messages.length - 1];
  check(
    "5.3 agent_message 不止一片，每一片都带 ACP 的正文格，最后一片的 messageId 与那些片相同、正文是同一串",
    messages.length > 1 &&
      messages.every((update) => Array.isArray(update.content)) &&
      chunks.length > 0 &&
      last !== undefined &&
      chunks.every((update) => update.messageId === last.messageId) &&
      last.content.length === 1 &&
      last.content[0].type === "text" &&
      last.content[0].text === REPLY,
    `two or more agent_message frames, the last one carrying "${REPLY}"`,
    JSON.stringify(messages),
  );

  const tail = turn[turn.length - 1];
  check(
    '5.4 这一段最后一条是 state_update，state 是 "idle"，stopReason 是 "end_turn"',
    tail !== undefined &&
      tail.sessionUpdate === "state_update" &&
      tail.state === "idle" &&
      tail.stopReason === "end_turn",
    'a state_update with state "idle" and stopReason "end_turn"',
    JSON.stringify(tail),
  );

  check(
    "5.5 收到的每一条 session/update 的 sessionId 都是这一段的 id",
    agent.updates.length > 0 && agent.updates.every((frame) => frame.sessionId === sessionId),
    `every frame carrying sessionId "${sessionId}"`,
    JSON.stringify(agent.updates.map((frame) => frame.sessionId)),
  );

  fake.hold(true);
  const requestsBefore = fake.requests.length;
  await agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "第二句" }] });
  await agent.until(
    () => fake.requests.length > requestsBefore,
    "the endpoint to take the second request",
  );
  agent.notify("session/cancel", { sessionId });
  await agent.until(() => turnEnd(agent.updates, firstEnd + 1) >= 0, "the cancelled turn to end");
  const cancelledEnd = turnEnd(agent.updates, firstEnd + 1);
  const cancelled = agent.updates[cancelledEnd].update;
  console.log(
    `cancelled segment -> ${JSON.stringify(agent.updates.slice(firstEnd + 1).map((f) => f.update))}`,
  );
  check(
    '6.1 session/cancel 之后收到 state_update，state 是 "idle"，stopReason 是 "cancelled"',
    cancelled.sessionUpdate === "state_update" &&
      cancelled.state === "idle" &&
      cancelled.stopReason === "cancelled",
    'a state_update with state "idle" and stopReason "cancelled"',
    JSON.stringify(cancelled),
  );
  fake.hold(false);

  const listed = await agent.request("session/list", {});
  const view = listed.sessions.find((row) => row.sessionId === sessionId);
  console.log(`session/list -> ${JSON.stringify(listed)}`);
  check(
    "7 session/list 里有这一段会话，cwd 是那个目录，updatedAt 是 RFC 3339，且没有 nextCursor",
    view !== undefined &&
      view.cwd === PROJECT_DIR &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(view.updatedAt) &&
      listed.nextCursor === undefined,
    `one session with cwd "${PROJECT_DIR}" and an RFC 3339 updatedAt`,
    JSON.stringify(view),
  );

  const closed = await agent.request("session/close", { sessionId });
  check(
    "8.1 session/close 交回一个空对象",
    JSON.stringify(closed) === "{}",
    "{}",
    JSON.stringify(closed),
  );

  const afterClose = await failureOf(() =>
    agent.request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "关掉之后再说一句" }],
    }),
  );
  console.log(`session/prompt (closed) -> ${JSON.stringify(afterClose)}`);
  check(
    "8.2 关掉之后再投被拒：-32002，data.sessionId 是那一段",
    afterClose?.code === -32002 && afterClose?.data?.sessionId === sessionId,
    `code -32002 with data.sessionId "${sessionId}"`,
    JSON.stringify(afterClose),
  );

  const unimplemented = await failureOf(() => agent.request("session/delete", { sessionId }));
  console.log(`session/delete -> ${JSON.stringify(unimplemented)}`);
  check(
    "9 未实现的方法被拒：-32601",
    unimplemented?.code === -32601,
    "code -32601",
    JSON.stringify(unimplemented),
  );

  agent.child.stdin.end();
  const ending = await agent.exited;
  check(
    "10 stdin 结束之后进程退出，退出码 0",
    ending.code === 0,
    "exit code 0",
    JSON.stringify(ending),
  );

  check(
    "10.2 stdout 上只有 ACP 帧：没有一条不是 JSON 的字节",
    agent.troubles.length === 0,
    "no stray bytes on stdout",
    agent.troubles.join(" | "),
  );

  const recorded = JSON.parse(await readFile(PATHS.hostFile, "utf8"));
  const versions = hello.info?.versions;

  const pkgVersion = async (name) => {
    const text = await readFile(resolve(REPO_ROOT, "packages", name, "package.json"), "utf8");
    return JSON.parse(text).version;
  };
  const declared = {
    host: await pkgVersion("host"),
    sdk: await pkgVersion("sdk"),
    core: await pkgVersion("core"),
  };
  check(
    "11.1 ACP initialize 的 info.versions 三格分别是那三个包自己的版本，host 那一格与发现文件逐字相同",
    versions !== undefined &&
      typeof versions.host === "string" &&
      versions.host !== "" &&
      typeof versions.sdk === "string" &&
      versions.sdk !== "" &&
      typeof versions.core === "string" &&
      versions.core !== "" &&
      versions.host === recorded.version &&
      versions.host === declared.host &&
      versions.sdk === declared.sdk &&
      versions.core === declared.core,
    `host "${declared.host}" / sdk "${declared.sdk}" / core "${declared.core}", host also "${recorded.version}"`,
    JSON.stringify(versions),
  );
  console.log(`initialize.info -> ${JSON.stringify(hello.info)}`);

  const help = await runCli(["--help"]);
  const wantedOptions = ["--ai-zen-dir", "--port", "--host", "--public", "--help"];
  const missingOptions = wantedOptions.filter((name) => !help.stdout.includes(name));
  check(
    "11.2 agents-host --help 列出五个选项名",
    help.code === 0 && missingOptions.length === 0,
    `exit 0 and ${wantedOptions.join(" ")}`,
    `exit ${help.code}, missing ${JSON.stringify(missingOptions)}`,
  );

  const copy = resolve("/tmp", `host-dist-${process.pid}`);
  await cp(resolve(REPO_ROOT, "packages/host/dist"), copy, { recursive: true });
  const moved = await runCli(["version"], resolve(copy, "cli.js"));
  await rm(copy, { recursive: true, force: true });
  const installed = await runCli(["version"]);
  check(
    "11.3 打包产物整个拷到临时目录之后 version 仍报得出宿主版本，与装上那一份逐字相同（注入真的接上了，不是碰巧读到了 package.json）",
    moved.code === 0 &&
      moved.stdout.trim() === installed.stdout.trim() &&
      installed.stdout.trim() === recorded.version,
    `"${recorded.version}" from both copies`,
    `copy: exit ${moved.code} "${moved.stdout.trim()}" / installed: "${installed.stdout.trim()}"`,
  );
} catch (cause) {
  failures.push("the run did not finish");
  console.log(`FAIL the run did not finish: ${describe(cause)}`);
} finally {
  if (agent !== undefined && agent.child.exitCode === null && agent.child.signalCode === null) {
    agent.child.kill("SIGTERM");
    await agent.exited;
  }
  if (fake !== undefined) await fake.close();

  await stopLeftovers();
}

if (failures.length > 0) {
  console.log(`failed: ${failures.join(" | ")}`);
  process.exitCode = 1;
} else {
  console.log("all eleven steps passed");
}
