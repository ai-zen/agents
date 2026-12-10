/**
 * 纵切自验：起一台假模型端点与一台真宿主，走三段 —— 空表、建会话、收到一条流。
 *
 * 端口从宿主的 stderr 读，不猜时序；三段都过退出码 0，任何一段不过退出码 1 并说清期望与实际。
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

/** 订阅开始之后收集每一片，直到末帧或流收尾；两者都没来就按时限判不过 */
function collectDeltas(client, sessionId) {
  const deltas = [];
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
    subscription = client["message.delta"].subscribe(
      { sessionId },
      {
        onData: (value) => {
          deltas.push(value);
          if (value.delta.finish_reason !== undefined) finish("finish_reason");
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
  return { deltas, done };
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

  const { deltas, done } = collectDeltas(client, session.id);
  await client["session.push"].mutate({ sessionId: session.id, text: "说一句话" });
  const ending = await done;

  const text = deltas.map((item) => item.delta.content ?? "").join("");
  console.log(`deltas (${ending}) -> ${JSON.stringify(deltas.map((item) => item.delta))}`);
  check(
    "3 message.delta 收到多片，拼起来与假端点的正文逐字相等",
    deltas.length > 1 && text === REPLY,
    `more than one delta and text "${REPLY}"`,
    `${deltas.length} deltas and text "${text}"`,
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
  console.log("all three steps passed");
}
