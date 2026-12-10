/**
 * 纵切自验：起一台假模型端点与一台真宿主，走四段 —— 空表、建会话、收到一条流、握手与拒绝。
 *
 * 端口从宿主的 stderr 读，不猜时序；四段都过退出码 0，任何一段不过退出码 1 并说清期望与实际。
 */
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createTRPCClient, createWSClient, wsLink } from "@trpc/client";

import { startFakeLlm } from "../packages/fake-llm/dist/index.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_ROOT = "/tmp/vslice-root";
const PROJECT_DIR = resolve(DATA_ROOT, "proj");
const REPLY = "你好，这是第一句。";

/** 一段之内等一个外部事件的时限：超时按不过处理，脚本因此不会挂在这里 */
const STEP_TIMEOUT_MS = 20000;

const failures = [];
/** 收尾时要放掉的东西：订阅、连接、进程、端点 */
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

/**
 * 起宿主并等它报出地址。地址那一行是它自己写出来的，脚本按那一行取端口。
 */
function startHost(baseUrl) {
  const child = spawn(
    process.execPath,
    [
      resolve(REPO_ROOT, "packages/host/dist/cli.js"),
      "serve",
      "--ai-zen-dir",
      DATA_ROOT,
      "--port",
      "0",
    ],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, FAKE_LLM_URL: baseUrl, FAKE_LLM_KEY: "vslice" },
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

/** 订阅开始之后收集每一片更新，直到流收尾；一直没动静就按时限判不过 */
function collectUpdates(client, sessionId) {
  const updates = [];
  let timer;
  let subscription;

  const done = new Promise((resolveDone, rejectDone) => {
    timer = setTimeout(() => {
      rejectDone(new Error(`subscription sent nothing new for ${STEP_TIMEOUT_MS}ms`));
    }, STEP_TIMEOUT_MS);
    const finish = (value) => {
      clearTimeout(timer);
      resolveDone(value);
    };
    subscription = client["session.update"].subscribe(
      { sessionId },
      {
        onData: (frame) => {
          updates.push(frame.update);
        },
        onError: (cause) => {
          clearTimeout(timer);
          rejectDone(cause);
        },
        onComplete: () => finish("completed"),
      },
    );
  });

  stops.push(() => subscription.unsubscribe());
  return { updates, done };
}

let fake;
let host;

try {
  fake = await startFakeLlm({ port: 0, reply: { content: REPLY } });
  console.log(`fake endpoint ${fake.url}`);

  host = startHost(fake.url);
  const url = await host.url;
  console.log(`host ${url}`);

  const wsClient = createWSClient({ url });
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
  const created = await client["session.create"].mutate({ workspaceId: ensured.workspace.id });
  const session = created.session;
  console.log(`session.create -> ${JSON.stringify(session)}`);
  check(
    "2 session.create 交回一行，nameSource 是 default",
    session.nameSource === "default" && session.workspaceId === ensured.workspace.id,
    `nameSource "default" and workspaceId "${ensured.workspace.id}"`,
    `nameSource "${session.nameSource}" and workspaceId "${session.workspaceId}"`,
  );

  const { updates, done } = collectUpdates(client, session.id);
  await client["session.push"].mutate({ sessionId: session.id, text: "说一句话" });
  const ending = await done;
  console.log(`updates (${ending}) -> ${JSON.stringify(updates)}`);

  // 3.1 正文片：至少两条，按序拼起来等于假端点给的正文
  const chunks = updates.filter((update) => update.sessionUpdate === "agent_message_chunk");
  const streamed = chunks.map((update) => update.content.text).join("");
  check(
    "3.1 至少两条 agent_message_chunk，按序拼起来与假端点的正文逐字相等",
    chunks.length >= 2 && streamed === REPLY,
    `two or more agent_message_chunk joining to "${REPLY}"`,
    `${chunks.length} chunks joining to "${streamed}"`,
  );

  // 3.2 定稿：恰好一条 agent_message，messageId 与那些片同一个，content 只有一个 text 块
  const messages = updates.filter((update) => update.sessionUpdate === "agent_message");
  const sole = messages.length === 1 ? messages[0] : undefined;
  const blocks = Array.isArray(sole?.content) ? sole.content : [];
  const oneTextBlock = blocks.length === 1 && blocks[0].type === "text";
  const sameMessageId =
    sole !== undefined &&
    chunks.length > 0 &&
    chunks.every((item) => item.messageId === sole.messageId);
  check(
    "3.2 恰好一条 agent_message，messageId 与那些片相同，content 是一个只有一个 text 块的数组，正文等于同一串",
    sole !== undefined && sameMessageId && oneTextBlock && blocks[0].text === REPLY,
    `one agent_message, the chunks' messageId, one text block with "${REPLY}"`,
    `${messages.length} agent_message, sameMessageId=${sameMessageId}, content=${JSON.stringify(sole?.content)}`,
  );

  // 3.3 第一片是快照：订阅挂上来的那一刻报一次状态，running 与 idle 都算，按当时实况
  const first = updates[0];
  check(
    '3.3 第一片是 state_update，state 是 "running" 或 "idle" 之一',
    first !== undefined &&
      first.sessionUpdate === "state_update" &&
      (first.state === "running" || first.state === "idle"),
    'a state_update with state "running" or "idle"',
    JSON.stringify(first),
  );

  // 3.4 最后一条是收尾状态：idle 加 end_turn
  const last = updates[updates.length - 1];
  check(
    '3.4 最后一条是 state_update，state 是 "idle"，stopReason 是 "end_turn"',
    last !== undefined &&
      last.sessionUpdate === "state_update" &&
      last.state === "idle" &&
      last.stopReason === "end_turn",
    'a state_update with state "idle" and stopReason "end_turn"',
    JSON.stringify(last),
  );

  // 3.5 不上线的那两样：pending 这个状态，以及 usage 与 finish_reason 这两个字段
  const leaked = updates.filter(
    (update) =>
      update.state === "pending" ||
      Object.hasOwn(update, "usage") ||
      Object.hasOwn(update, "finish_reason"),
  );
  check(
    '3.5 片里不出现 "pending" 这个 state，也不出现 usage 与 finish_reason 这两个字段',
    updates.length > 0 && leaked.length === 0,
    'no state "pending", no usage and no finish_reason',
    leaked.length === 0 ? "nothing leaked" : JSON.stringify(leaked),
  );

  // 4.1 握手：协议版本、过程名、模块名
  const hello = await client["host.initialize"].query();
  const wanted = [
    "workspace.list",
    "session.create",
    "session.push",
    "session.update",
    "host.initialize",
  ];
  const absent = wanted.filter((name) => !hello.procedures.includes(name));
  check(
    "4.1 host.initialize 报 protocolVersion 1，过程名里含那五条，modules 是空数组",
    hello.protocolVersion === 1 &&
      absent.length === 0 &&
      Array.isArray(hello.modules) &&
      hello.modules.length === 0,
    `protocolVersion 1, procedures containing ${wanted.join(", ")}, modules []`,
    `protocolVersion ${hello.protocolVersion}, absent ${JSON.stringify(absent)}, modules ${JSON.stringify(hello.modules)}`,
  );

  // 4.2 表上没有的名字：宿主必须回一条带分类的错误，不是静默等超时
  let unknown;
  try {
    await client["nope.nothing"].query();
  } catch (cause) {
    unknown = cause;
  }
  const unknownData = unknown?.data ?? {};
  check(
    '4.2 叫一个表上没有的名字收到一条错误，hostCategory 是 "not-found" 或 "unsupported"，message 非空',
    unknown !== undefined &&
      (unknownData.hostCategory === "not-found" || unknownData.hostCategory === "unsupported") &&
      typeof unknown.message === "string" &&
      unknown.message !== "",
    'an error with hostCategory "not-found" or "unsupported" and a non-empty message',
    unknown === undefined
      ? "no error"
      : `hostCategory ${JSON.stringify(unknownData.hostCategory)} message ${JSON.stringify(unknown.message)}`,
  );

  // 4.3 指名一段不存在的会话：码与分类都要落到线上，句子里带那个 id
  const ghostId = "00000000-0000-4000-8000-000000000000";
  let ghost;
  try {
    await client["session.push"].mutate({ sessionId: ghostId, text: "说一句话" });
  } catch (cause) {
    ghost = cause;
  }
  const ghostData = ghost?.data ?? {};
  check(
    "4.3 session.push 指一段不存在的会话收到 not-found / session-missing，句子里带那个 id",
    ghost !== undefined &&
      ghostData.hostCategory === "not-found" &&
      ghostData.hostCode === "session-missing" &&
      typeof ghost.message === "string" &&
      ghost.message.includes(ghostId),
    `hostCategory "not-found", hostCode "session-missing", message containing "${ghostId}"`,
    ghost === undefined
      ? "no error"
      : `hostCategory ${JSON.stringify(ghostData.hostCategory)} hostCode ${JSON.stringify(ghostData.hostCode)} message ${JSON.stringify(ghost.message)}`,
  );
} catch (cause) {
  failures.push("the run did not finish");
  console.log(`FAIL the run did not finish: ${describe(cause)}`);
} finally {
  for (const stop of stops) stop();
  if (host !== undefined) {
    host.child.kill("SIGTERM");
    if (host.child.exitCode === null) {
      await new Promise((resolveExit) => host.child.once("exit", resolveExit));
    }
  }
  if (fake !== undefined) await fake.close();
}

if (failures.length > 0) {
  console.log(`failed: ${failures.join(" | ")}`);
  process.exitCode = 1;
} else {
  console.log("all four steps passed");
}
