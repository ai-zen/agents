/**
 * 纵切自验：起一台假模型端点与一台真宿主，走九段 —— 空表、建会话、没唤醒就投递被拒、
 * 叫醒之后一段完整的流、同一段会话上再投一句的第二段流，关掉宿主再起一台看行还在不在原处，
 * 投递自己的身份与重投：那句话带着 messageId 上流、落进历史，同一把幂等键重投不产生第二条，
 * 关掉再打开：上一次说过的话与还没被取走的那几句都要回来，那几句自己接着跑，
 * 最后一段停与关：取消一轮、关掉一段会话，看订阅的收尾、列表上的死活与留在原处的历史。
 *
 * 端口从宿主的 stderr 读，不猜时序；九段都过退出码 0，任何一条不过退出码 1，期望与实际都打出来。
 * 第四、五段只挂一条订阅：流跟着会话走，不跟着某一次订阅走 —— 第二句不重订，它还得在同一条流上出现。
 */
import { spawn } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createTRPCClient, createWSClient, wsLink } from "@trpc/client";

import { startFakeLlm } from "../packages/fake-llm/dist/index.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_ROOT = "/tmp/vslice-root";
const PROJECT_DIR = resolve(DATA_ROOT, "proj");
const DATABASE_FILE = resolve(DATA_ROOT, "ai-zen.v2.db");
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
 * 数据根上那一份库：行落了盘之后重跑，第 1 段会看到上一次留下的行。
 * 每次从一份空库开始，第 1 段那句「空表」才是真的空表。
 */
async function resetDatabase() {
  for (const suffix of ["", "-wal", "-shm"]) {
    await rm(`${DATABASE_FILE}${suffix}`, { force: true });
  }
}

/**
 * 关掉一台宿主：先 SIGTERM 让它走完自己的收尾（库就是在那里关的），再等进程真的退出。
 * 不等就起第二台，两边会同时挂在同一份库上，测的就不再是「重启之后还在」。
 */
async function stopHost(target) {
  if (target === undefined) return;
  if (target.child.exitCode !== null || target.child.signalCode !== null) return;
  target.child.kill("SIGTERM");
  await new Promise((resolveExit) => target.child.once("exit", resolveExit));
}

/**
 * 关掉一台宿主，等不到干净收尾就硬杀。
 * 第八段要的那个现场里有一轮永远跑不完（它的请求被假端点卡着），SIGTERM 之后那一轮仍然守着一条
 * 不会应答的连接，进程不退出 —— 而这一笔要的本来就是「进程突然没了」，行早已提交在库里。
 */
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

/** 这一条流上「这一轮开跑」那一片出现过几次 */
function runningCount(frames) {
  return frames.filter(
    (update) => update.sessionUpdate === "state_update" && update.state === "running",
  ).length;
}

/**
 * 等着看某件事不发生：`ms` 之内那个判断始终不成立就算过。重投那一句若真的进了队列，下一轮会在
 * 这一段时间里打出 running，并再打一次端点。
 */
async function staysQuiet(predicate, what, ms = 1000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) throw new Error(`"${what}" happened while it should not have`);
    await sleep(POLL_MS);
  }
}

/** 一条历史里那句话：这一笔的块只有文本块 */
function textOf(entry) {
  return entry.content.map((block) => block.text).join("");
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
let hostB;
let hostC;

try {
  // 库要在起第一台宿主之前清掉：行落在磁盘上之后，不清就看不到第 1 段要的空表
  await resetDatabase();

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
  /**
   * 第四、五段只看一轮之内的片：投递那一句自己的 `user_message` 落在 running 之前，它属于第七段
   * 要查的那件事，不属于这里「一段流该有的四样」。
   */
  const turnFrames = () =>
    stream.updates.filter((update) => update.sessionUpdate !== "user_message");
  // 订阅挂稳（快照到了）再投：流是「快照加变化」，挂上来之前发生的那一段不会重放
  await stream.until(() => stream.updates.length > 0, "the snapshot frame");
  await client["session.push"].mutate({ sessionId: session.id, text: "说一句话" });
  await stream.until(() => turnEnd(turnFrames(), 0) !== undefined, "the first turn to end");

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

  const firstEnd = turnEnd(turnFrames(), 0);
  checkSegment(["4.3", "4.4", "4.5", "4.6"], turnFrames().slice(1, firstEnd + 1), REPLY);

  // 5 同一段会话再投一句：同一条订阅上再收一段完整的流，中间隔着上一段的 idle
  await client["session.push"].mutate({ sessionId: session.id, text: "再说一句" });
  await stream.until(
    () => turnEnd(turnFrames(), firstEnd + 1) !== undefined,
    "the second turn to end",
  );

  const beforeSecond = turnFrames()[firstEnd];
  const headOfSecond = turnFrames()[firstEnd + 1];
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

  // 6 重启之后还在：同一个数据根上再起一台宿主，行必须还是原处那一份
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

  const wsClientB = createWSClient({ url: urlB });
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

  // 7 投递自己的身份与重投：那句话带着 messageId 上流、落进历史，同一把幂等键重投不产生第二条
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
    text: SENTENCE,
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
    "7.2 订阅上收到一条 user_message，messageId 与投递交回的那个相同",
    said !== undefined && said.messageId === sent.messageId,
    `one user_message with messageId "${sent.messageId}"`,
    `${JSON.stringify(said)}`,
  );
  check(
    "7.3 那条 user_message 的 content 就是那一句话：一个 text 块",
    said !== undefined &&
      Array.isArray(said.content) &&
      said.content.length === 1 &&
      said.content[0].type === "text" &&
      said.content[0].text === SENTENCE,
    `one text block with "${SENTENCE}"`,
    JSON.stringify(said?.content),
  );
  check(
    "7.4 那条 user_message 在第一条 agent_message_chunk 之前",
    userAt >= 0 && chunkAt >= 0 && userAt < chunkAt,
    "the user_message before the first chunk",
    `user_message at ${userAt}, first chunk at ${chunkAt}`,
  );

  const history = await clientB["session.history"].query({ sessionId: seventhId });
  console.log(`session.history -> ${JSON.stringify(history.messages)}`);
  const asked = history.messages[0];
  const answered = history.messages[1];
  check(
    "7.5 history 至少两条：第一条是用户说的那句话，第二条是假端点的回复",
    history.messages.length >= 2 &&
      asked !== undefined &&
      asked.role === "user" &&
      textOf(asked) === SENTENCE &&
      answered !== undefined &&
      answered.role === "assistant" &&
      textOf(answered) === REPLY,
    `two or more messages: a user one with "${SENTENCE}" then an assistant one with "${REPLY}"`,
    `${history.messages.length} messages: ${JSON.stringify(history.messages)}`,
  );

  const requestsBefore = fake.requests.length;
  const runningBefore = runningCount(seventhStream.updates);
  const repeated = await clientB["session.push"].mutate({
    sessionId: seventhId,
    text: SENTENCE,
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
      text: "同一把键换了一句话",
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

  // 8 关掉再打开：记忆与还没被取走的排队条目都要回来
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

  await clientB["session.push"].mutate({ sessionId: eighthId, text: FIRST });
  await eighthStream.until(
    () => turnEnd(eighthStream.updates, 0) !== undefined,
    "the first turn of the eighth session",
  );

  /**
   * 第二句要造的就是「已经被取走、还在跑」：端点先卡住不应答，它那一轮就不会跑完，
   * 跟着投的第三句于是只能压在队列账上等 —— 这一句才是第八段要验的那一条。
   * 不等它跑完就关宿主做不到同一个现场：投递一到，那一句当场就被取走了。
   */
  fake.hold(true);
  await clientB["session.push"].mutate({ sessionId: eighthId, text: RUNNING });
  await eighthStream.until(
    () => runningCount(eighthStream.updates) > 1,
    "the second turn to start",
  );
  await clientB["session.push"].mutate({ sessionId: eighthId, text: WAITING });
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

  const wsClientC = createWSClient({ url: urlC });
  stops.push(() => wsClientC.close());
  const clientC = createTRPCClient({ links: [wsLink({ client: wsClientC })] });

  // 唤醒之前先读一次历史：跑完的那几条与压着没取走的那一问都该在账上
  const kept = await clientC["session.history"].query({ sessionId: eighthId });
  console.log(`session.history (host C, before wake) -> ${JSON.stringify(kept.messages)}`);
  const keptTexts = kept.messages.map(textOf);
  check(
    "8.2 重启之后还没唤醒：历史交出四条 —— 第一问、第一答、还在跑的第二问、压着没取走的第三问，正文逐字相等",
    kept.messages.length === 4 &&
      kept.messages[0]?.role === "user" &&
      keptTexts[0] === FIRST &&
      kept.messages[1]?.role === "assistant" &&
      keptTexts[1] === REPLY &&
      kept.messages[2]?.role === "user" &&
      keptTexts[2] === RUNNING &&
      kept.messages[3]?.role === "user" &&
      keptTexts[3] === WAITING,
    `four messages: "${FIRST}", "${REPLY}", "${RUNNING}", "${WAITING}"`,
    `${kept.messages.length} messages: ${JSON.stringify(kept.messages)}`,
  );

  // 端点还卡着：装回来的那一句一开跑，请求就停在端点那里，订阅来得及挂上去再放流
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
  const last = afterRestore.messages.at(-1);
  check(
    "8.8 历史比第 8.2 步多一条，末条是那一问的回话（那一问自己那一行在投递那一刻就落了库，因此只多一条）",
    afterRestore.messages.length === kept.messages.length + 1 &&
      last !== undefined &&
      last.role === "assistant" &&
      textOf(last) === REPLY,
    `${kept.messages.length + 1} messages ending with an assistant one carrying "${REPLY}"`,
    `${afterRestore.messages.length} messages ending with ${JSON.stringify(last)}`,
  );

  const waitingAsked = afterRestore.messages.filter(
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

  // 9 停与关：取消一轮、关掉一段会话，之后的列表、订阅收尾与历史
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

  // 端点先卡住：取消到达的那一刻这一轮正停在请求上，一个字都还没吐出来
  fake.hold(true);
  await clientC["session.push"].mutate({ sessionId: ninthId, text: CANCELLED });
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

  // 被掐掉的那条连接，端点那一侧要先看到它断了再放行：不然它把字节写进一条已经断掉的连接
  await sleep(100);
  fake.hold(false);

  await clientC["session.push"].mutate({ sessionId: ninthId, text: AFTER_CANCEL });
  /** 取消之后那一段只看一轮之内的片：投递自己的 `user_message` 不属于这里要查的四样 */
  const afterCancel = () =>
    ninthStream.updates
      .slice(cancelEnd + 1)
      .filter((update) => update.sessionUpdate !== "user_message");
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
  check(
    "9.11 session.close 交回一个空对象",
    JSON.stringify(closed) === "{}",
    "{}",
    JSON.stringify(closed),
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
    clientC["session.push"].mutate({ sessionId: ninthId, text: "关掉之后再说一句" }),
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
  check(
    "9.16 session.close 一段不存在的会话也回一个空对象：幂等",
    JSON.stringify(closedGhost) === "{}",
    "{}",
    JSON.stringify(closedGhost),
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
} catch (cause) {
  failures.push("the run did not finish");
  console.log(`FAIL the run did not finish: ${describe(cause)}`);
} finally {
  for (const stop of stops) stop();
  await stopHost(host);
  await stopHost(hostB);
  await stopHost(hostC);
  if (fake !== undefined) await fake.close();
}

if (failures.length > 0) {
  console.log(`failed: ${failures.join(" | ")}`);
  process.exitCode = 1;
} else {
  console.log("all nine steps passed");
}
