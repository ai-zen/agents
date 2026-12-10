/**
 * 纵切自验：起一台假模型端点与一台真宿主，走五段 —— 空表、建会话、没唤醒就投递被拒、
 * 叫醒之后一段完整的流、同一段会话上再投一句的第二段流。
 *
 * 端口从宿主的 stderr 读，不猜时序；五段都过退出码 0，任何一条不过退出码 1，期望与实际都打出来。
 * 全程只挂一条订阅：流跟着会话走，不跟着某一次订阅走 —— 第二句不重订，它还得在同一条流上出现。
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
/** 等一片新更新时的探询间隔 */
const POLL_MS = 20;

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

function sleep(ms) {
  return new Promise((resolveLater) => setTimeout(resolveLater, ms));
}

/** 这一条该失败：交回错误，没失败交回 undefined */
async function failureOf(call) {
  try {
    await call();
    return undefined;
  } catch (cause) {
    return cause;
  }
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

/**
 * 挂上一条订阅，把每一片按到达顺序攒着；等某一刻的样子由一个条件问出来，不问「流走完了没有」——
 * 这一段会话的流是常开的，它不会收尾。
 */
function subscribeUpdates(client, sessionId) {
  const updates = [];
  let failure;
  let completed = false;

  const subscription = client["session.update"].subscribe(
    { sessionId },
    {
      onData: (frame) => {
        updates.push(frame.update);
      },
      onError: (cause) => {
        failure = cause;
      },
      onComplete: () => {
        completed = true;
      },
    },
  );
  stops.push(() => subscription.unsubscribe());

  return {
    updates,
    get failure() {
      return failure;
    },
    get completed() {
      return completed;
    },
    /** 等到条件成立；流上报错或超时都算不过 */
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

/**
 * 第 `from` 片之后第一段结束在哪一片上：一条带结束原因的 `idle`。
 * 快照那一条 `idle` 没有结束原因，所以它不会被当成一段的尾。
 */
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

/**
 * 一段流该有的四样，逐条打印。`numbers` 是这四条检查各自编号，两段流各有自己的编号。
 */
function checkSegment(numbers, frames, reply) {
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
  const sole = messages.length === 1 ? messages[0] : undefined;
  const blocks = Array.isArray(sole?.content) ? sole.content : [];
  const sameMessageId =
    sole !== undefined &&
    chunks.length > 0 &&
    chunks.every((item) => item.messageId === sole.messageId);
  check(
    `${messageNumber} 恰好一条 agent_message，messageId 与那些片相同，content 是一个 text 块且正文等于同一串`,
    sole !== undefined &&
      sameMessageId &&
      blocks.length === 1 &&
      blocks[0].type === "text" &&
      blocks[0].text === reply,
    `one agent_message, the chunks' messageId, one text block with "${reply}"`,
    `${messages.length} agent_message, sameMessageId=${sameMessageId}, content=${JSON.stringify(sole?.content)}`,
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

try {
  fake = await startFakeLlm({ port: 0, reply: { content: REPLY } });
  console.log(`fake endpoint ${fake.url}`);

  host = startHost(fake.url);
  const url = await host.url;
  console.log(`host ${url}`);

  const wsClient = createWSClient({ url });
  stops.push(() => wsClient.close());
  const client = createTRPCClient({ links: [wsLink({ client: wsClient })] });

  // 1 空表
  const listed = await client["workspace.list"].query();
  check(
    "1 workspace.list 交回一份空表",
    Array.isArray(listed) && listed.length === 0,
    "[]",
    JSON.stringify(listed),
  );

  // 2 一个项目，一段会话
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

  // 3 还没唤醒就投递：被拒，投递不创建也不复活会话
  const ghostId = "00000000-0000-4000-8000-000000000000";

  const dead = await failureOf(() =>
    client["session.push"].mutate({ sessionId: session.id, text: "说一句话" }),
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
    client["session.push"].mutate({ sessionId: ghostId, text: "说一句话" }),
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

  // 4 叫醒、订阅（全程唯一一条）、投一句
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
  // 订阅挂稳（快照到了）再投：流是「快照加变化」，挂上来之前发生的那一段不会重放
  await stream.until(() => stream.updates.length > 0, "the snapshot frame");
  await client["session.push"].mutate({ sessionId: session.id, text: "说一句话" });
  await stream.until(() => turnEnd(stream.updates, 0) !== undefined, "the first turn to end");

  const snapshot = stream.updates[0];
  check(
    '4.2 订阅挂上来先给一片快照：state_update，state 是 "idle" 或 "running" 之一，不带结束原因',
    snapshot !== undefined &&
      snapshot.sessionUpdate === "state_update" &&
      (snapshot.state === "idle" || snapshot.state === "running") &&
      snapshot.stopReason === undefined,
    'a snapshot state_update with state "idle" or "running" and no stopReason',
    JSON.stringify(snapshot),
  );

  const firstEnd = turnEnd(stream.updates, 0);
  checkSegment(["4.3", "4.4", "4.5", "4.6"], stream.updates.slice(1, firstEnd + 1), REPLY);

  // 5 同一段会话再投一句：同一条订阅上再收一段完整的流，中间隔着上一段的 idle
  await client["session.push"].mutate({ sessionId: session.id, text: "再说一句" });
  await stream.until(
    () => turnEnd(stream.updates, firstEnd + 1) !== undefined,
    "the second turn to end",
  );

  const beforeSecond = stream.updates[firstEnd];
  const headOfSecond = stream.updates[firstEnd + 1];
  check(
    "5.1 第二段紧接在上一段收尾之后：前一条是 idle，这一段第一条是 running —— 轮与轮之间的边界就在这一对",
    beforeSecond !== undefined &&
      beforeSecond.sessionUpdate === "state_update" &&
      beforeSecond.state === "idle" &&
      headOfSecond !== undefined &&
      headOfSecond.sessionUpdate === "state_update" &&
      headOfSecond.state === "running",
    "idle then running, two adjacent frames",
    `${JSON.stringify(beforeSecond)} then ${JSON.stringify(headOfSecond)}`,
  );

  const secondEnd = turnEnd(stream.updates, firstEnd + 1);
  checkSegment(
    ["5.2", "5.3", "5.4", "5.5"],
    stream.updates.slice(firstEnd + 1, secondEnd + 1),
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
  console.log("all five steps passed");
}
