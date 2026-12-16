/**
 * `agents-host send` 自验：起一台假模型端点与一台真宿主，然后用**真的那条命令**（`packages/host/dist/cli.js
 * send`）往里面投话。十一组：
 *
 * 1. 宿主不在（空数据根）：非 0 退出码 ＋ 一句错，stdout 一个字节都没有，也不拉起一台；
 * 2. 按名字（以及按 id）投一句：退出码 0、stdout 一行 JSON 带 `messageId`，那一段会话真的取了这句话并答了；
 *    带 `--source` 投的那一句在历史里带着「这条消息来自 <label> 自动推送」那一行，空标签被宿主拒；
 * 3. 同一把幂等键、同一句正文再投一次：同一个 `messageId`，历史里那一句只有一条；
 * 4. 同一把幂等键换一句正文：宿主拒（那一句说清键收下的是另一句话），退出码非 0；
 * 5. 正文带空格与换行：`--` 之后那几个词拼成一句，落进历史的是那一整句；
 * 6. 正文里的 `--help` 不吞：投出去的是那一句，不是一份用法；
 * 7. 会话不在：非 0 退出码 ＋ 一句「这一台宿主上没有那一段」；
 * 8. 会话在、没有活 agent：非 0 退出码 ＋ 一句「先叫醒它」，而且投完它还是死的（投递不复活会话）；
 * 9. 输入闸关着：非 0 退出码 ＋ 一句「输入闸关着」，闸开回来之后同一段照样收得进；
 * 10. 同名的两段：非 0 退出码，那一句点名那两个 id；
 * 11. 用法错（没有 `--`、`--` 之后没有正文、`--priority` 给另一档、缺 `--session`）：退出码 2。
 *
 * 十一组都过退出码 0，任何一条不过退出码 1，期望与实际都打出来。
 * 数据根是 `/tmp/send-smoke-root`（宿主不在那一组用 `/tmp/send-smoke-empty`），两处开头清、结尾清；
 * 收残留只杀自己那一台（按该数据根 `v2/run/host.json` 上的 pid），不碰别的宿主。
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { pathsFor } from "../packages/sdk/dist/host/paths.js";
import { connectHostApi, localToken } from "../packages/sdk/dist/server-client/index.js";
import { startFake } from "./fake.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = resolve(REPO_ROOT, "packages/host/dist/cli.js");
const DATA_ROOT = "/tmp/send-smoke-root";
const PATHS = pathsFor(DATA_ROOT);
const PROJECT_DIR = resolve(DATA_ROOT, "proj");
/** 宿主不在那一组的数据根：空目录，一台宿主都没有起过 */
const EMPTY_ROOT = "/tmp/send-smoke-empty";

const REPLY = "你好，这是第一句。";
const ENDPOINT_ID = "send-smoke-endpoint";
const MODEL_ID = "send-smoke-model";
/** `--session` 按名字认的那一段 */
const NAME = "cron-target";
/** 同名的两段：报错那一句要点名的就是这两个 id */
const SHARED_NAME = "build";
const BODY = "该看日志了";
const KEY = "send-smoke-idempotency-key";
/** 等一个外部事件（那一轮答完、历史里出现某一句）的时限：超时按不过处理，脚本不会挂在这里 */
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

function sleep(ms) {
  return new Promise((resolveLater) => setTimeout(resolveLater, ms));
}

/** 跑一条命令，把两个流与退出码收下来 */
function runCli(args) {
  const child = spawn(process.execPath, [CLI, ...args], {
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

/** 一条消息的正文：一句话，或者一组内容块（取其中的文字段） */
function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((section) =>
      section !== null && typeof section === "object" && section.type === "text"
        ? section.text
        : "",
    )
    .join("");
}

/** 一份 JSON 一行：读不出来就是 undefined（不是它该有的形状，check 会报出来） */
function receiptOf(stdout) {
  const lines = stdout
    .trim()
    .split("\n")
    .filter((line) => line !== "");
  if (lines.length !== 1) return undefined;
  try {
    return JSON.parse(lines[0]);
  } catch {
    return undefined;
  }
}

/** 上一次运行留下的那一台：数据根要清空，先把它收掉（只按这一份数据根上的 pid 收） */
async function stopLeftovers(dataRoot) {
  let recorded;
  try {
    recorded = JSON.parse(readFileSync(pathsFor(dataRoot).hostFile, "utf8"));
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

/** 起宿主并等它报出地址：地址那一行是它自己写出来的，脚本按那一行取端口 */
function startHost(baseUrl) {
  const env = { ...process.env };
  // 继承来的那两格先删掉：它们与这一趟写的模型无关，留着只会让这一台多出一台不该用的模型
  delete env.FAKE_LLM_URL;
  delete env.FAKE_LLM_KEY;
  const child = spawn(process.execPath, [CLI, "serve", "--ai-zen-dir", DATA_ROOT, "--port", "0"], {
    cwd: REPO_ROOT,
    env,
    stdio: ["ignore", "inherit", "pipe"],
  });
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
      rejectUrl(
        new Error(`host exited with code ${String(code)} before printing an address: ${seen}`),
      );
    });
  });
  return { child, url };
}

/** 停自己那一台：信号收了之后就不必等第二次 */
async function stopHost(child) {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && child.exitCode === null) await sleep(POLL_MS);
}

let fake;
let host;
let connected;

try {
  await stopLeftovers(DATA_ROOT);
  await stopLeftovers(EMPTY_ROOT);
  await rm(DATA_ROOT, { recursive: true, force: true });
  await rm(EMPTY_ROOT, { recursive: true, force: true });
  await mkdir(PROJECT_DIR, { recursive: true });
  await mkdir(EMPTY_ROOT, { recursive: true });

  // 1. 宿主不在：不拉起、不投成一份假回执
  const noHost = await runCli([
    "send",
    "--ai-zen-dir",
    EMPTY_ROOT,
    "--session",
    "anything",
    "--",
    BODY,
  ]);
  check("1.1 宿主不在 → 退出码非 0", noHost.code === 1, 1, noHost.code);
  check(
    "1.2 宿主不在 → 那一句说清没有发现文件",
    noHost.stderr.includes("Cannot reach a host: no discovery file at"),
    "一句说清没有发现文件",
    JSON.stringify(noHost.stderr),
  );
  check(
    "1.3 宿主不在 → stdout 一个字节都没有",
    noHost.stdout === "",
    "",
    JSON.stringify(noHost.stdout),
  );
  check(
    "1.4 宿主不在 → 没有顺手拉起一台",
    !existsSync(pathsFor(EMPTY_ROOT).hostFile),
    "那个数据根上仍然没有发现文件",
    "发现文件被写出来了",
  );

  fake = await startFake({ port: 0, reply: { content: REPLY } });
  console.log(`fake endpoint ${fake.url}`);

  host = startHost(fake.url);
  const url = await host.url;
  console.log(`host ${url}`);

  connected = await connectHostApi(url, { token: localToken(PATHS.tokenFile) });
  const api = connected.api;

  // 先把端点与默认模型写进库：宿主没有「环境变量里那台模型」的兜底，不写这一步第一句话就停在「解析不出模型」
  await api["models.endpoints.create"].mutate({
    endpoint: {
      id: ENDPOINT_ID,
      name: "Send smoke fake endpoint",
      apiKey: "send-smoke",
      baseUrl: fake.url,
      description: "The fake endpoint of this run",
    },
  });
  await api["models.text.create"].mutate({
    model: {
      id: MODEL_ID,
      name: "Send smoke fake model",
      endpointId: ENDPOINT_ID,
      modelName: "fake-model",
      family: "chat-completions",
      vision: false,
    },
  });
  await api["settings.set"].mutate({ key: "defaultModel", value: MODEL_ID });
  // 自动起名要单独发一次请求，那会打乱「这一句话答了几轮」这一组的读数
  await api["settings.set"].mutate({ key: "autoTitle", value: false });

  const { workspace } = await api["workspace.ensure"].mutate({ cwd: PROJECT_DIR });
  // `Config` 启动读一次，库里刚写的端点与模型要显式重读一次才进内存（`workspace.reload` 就是那一趟）
  await api["workspace.reload"].mutate({ workspaceId: workspace.id });
  const { session: named } = await api["session.create"].mutate({ workspaceId: workspace.id });
  await api["session.rename"].mutate({ sessionId: named.id, name: NAME });
  await api["session.wake"].mutate({ sessionId: named.id });

  const history = async () =>
    (await api["session.history"].query({ sessionId: named.id })).messages;
  /** 等到那个条件成立并把值交回来；等不到就抛（外面的 catch 记一条不过，脚本不会挂在这里） */
  const until = async (predicate, what) => {
    const deadline = Date.now() + STEP_TIMEOUT_MS;
    for (;;) {
      const value = await predicate();
      if (value) return value;
      if (Date.now() >= deadline) {
        throw new Error(`nothing met "${what}" within ${STEP_TIMEOUT_MS}ms`);
      }
      await sleep(POLL_MS);
    }
  };

  // 2. 按名字投一句：真的取走并答了
  const sent = await runCli([
    "send",
    "--ai-zen-dir",
    DATA_ROOT,
    "--session",
    NAME,
    "--idempotency-key",
    KEY,
    "--",
    BODY,
  ]);
  const receipt = receiptOf(sent.stdout);
  check("2.1 按名字投一句 → 退出码 0", sent.code === 0, 0, `${String(sent.code)} / ${sent.stderr}`);
  check(
    "2.2 stdout 是一行 JSON，带 messageId",
    typeof receipt?.messageId === "string",
    "一行 JSON",
    JSON.stringify(sent.stdout),
  );
  check(
    "2.3 回执里的 sessionId 是那一段的 id（名字认出来的那一段）",
    receipt?.sessionId === named.id,
    named.id,
    String(receipt?.sessionId),
  );
  const answered = await until(
    async () =>
      (await history()).find((m) => m.role === "assistant" && textOf(m.content) === REPLY),
    "2.4 那一段会话真的取了这一句并答了",
  );
  check(
    "2.4 那一段会话真的取了这一句并答了",
    answered !== undefined,
    `历史里有一条 assistant「${REPLY}」`,
    "没有",
  );
  check(
    "2.5 投进去的那一句落进历史（正文逐字）",
    (await history()).some((m) => m.role === "user" && textOf(m.content) === BODY),
    `user「${BODY}」`,
    "没有",
  );
  check(
    "2.6 那一句是投进去的那一条（id 与回执同值）",
    (await history()).some((m) => m.role === "user" && m.id === receipt?.messageId),
    receipt?.messageId,
    "历史里没有这个 id",
  );

  // 2.7 按 id 也投得到（`--session` 的另一半：id 先认，名字后认）
  const BY_ID = "按 id 投的一句";
  const byId = await runCli([
    "send",
    "--ai-zen-dir",
    DATA_ROOT,
    "--session",
    named.id,
    "--",
    BY_ID,
  ]);
  check("2.7 按 id 投一句 → 退出码 0", byId.code === 0, 0, `${String(byId.code)} / ${byId.stderr}`);
  check(
    "2.8 回执里的 sessionId 就是那一个 id",
    receiptOf(byId.stdout)?.sessionId === named.id,
    named.id,
    String(receiptOf(byId.stdout)?.sessionId),
  );
  const byIdLanded = await until(
    async () => (await history()).find((m) => m.role === "user" && textOf(m.content) === BY_ID),
    "2.9 按 id 投的那一句也进历史",
  );
  check("2.9 按 id 投的那一句也进历史", byIdLanded !== undefined, `user「${BY_ID}」`, "没有");

  // 2.10 带 `--source` 投的那一句：历史里那一句顶上多一行「这条消息来自 <label> 自动推送」
  const SOURCED = "定时任务投的那一句";
  const LABEL = "cron";
  const sourced = await runCli([
    "send",
    "--ai-zen-dir",
    DATA_ROOT,
    "--session",
    NAME,
    "--source",
    LABEL,
    "--",
    SOURCED,
  ]);
  check(
    "2.10 带 --source 投一句 → 退出码 0",
    sourced.code === 0,
    0,
    `${String(sourced.code)} / ${sourced.stderr}`,
  );
  const NOTE = `// 这条消息来自 ${LABEL} 自动推送（`;
  const sourcedLanded = await until(
    async () =>
      (await history()).find((m) => m.role === "user" && textOf(m.content).startsWith(NOTE)),
    "2.11 历史里那一句带着来源注释",
  );
  check(
    "2.11 历史里那一句带着来源注释（点名了那个标签）",
    sourcedLanded !== undefined &&
      textOf(sourcedLanded.content).endsWith(`\n\n${SOURCED}`) &&
      sourcedLanded.id === receiptOf(sourced.stdout)?.messageId,
    `${JSON.stringify(NOTE)} ＋ 那一句`,
    "没有",
  );

  // 2.12 空标签不是一个来源：宿主按 invalid-params 拒，那一句原样上屏
  const blankLabel = await runCli([
    "send",
    "--ai-zen-dir",
    DATA_ROOT,
    "--session",
    NAME,
    "--source",
    "",
    "--",
    SOURCED,
  ]);
  check("2.12 --source 空串 → 退出码非 0", blankLabel.code === 1, 1, blankLabel.code);
  check(
    "2.13 那一句说清 source 是空串（宿主原话）",
    blankLabel.stderr.includes("source 是一个空串"),
    "宿主那一句",
    JSON.stringify(blankLabel.stderr),
  );
  check(
    "2.14 空标签拒掉时不往 stdout 写字",
    blankLabel.stdout === "",
    "",
    JSON.stringify(blankLabel.stdout),
  );

  // 3. 同一把幂等键、同一句正文再投一次
  const again = await runCli([
    "send",
    "--ai-zen-dir",
    DATA_ROOT,
    "--session",
    NAME,
    "--idempotency-key",
    KEY,
    "--",
    BODY,
  ]);
  check(
    "3.1 同一把键同一句再投 → 同一个 messageId",
    again.code === 0 && receiptOf(again.stdout)?.messageId === receipt?.messageId,
    receipt?.messageId,
    `${String(again.code)} / ${again.stdout}`,
  );
  check(
    "3.2 历史里那一句只有一条（重投不多落一条）",
    (await history()).filter((m) => m.role === "user" && textOf(m.content) === BODY).length === 1,
    1,
    (await history()).filter((m) => m.role === "user" && textOf(m.content) === BODY).length,
  );

  // 4. 同一把键换一句正文：宿主拒，那一句原样上屏
  const mismatch = await runCli([
    "send",
    "--ai-zen-dir",
    DATA_ROOT,
    "--session",
    NAME,
    "--idempotency-key",
    KEY,
    "--",
    "另一句话",
  ]);
  check("4.1 同一把键换了正文 → 退出码非 0", mismatch.code === 1, 1, mismatch.code);
  check(
    "4.2 那一句说清键收下的是另一句话（宿主原话）",
    mismatch.stderr.includes("已经收下的是另一句话"),
    "宿主那一句",
    JSON.stringify(mismatch.stderr),
  );
  check(
    "4.3 投不进去时不往 stdout 写字",
    mismatch.stdout === "",
    "",
    JSON.stringify(mismatch.stdout),
  );

  // 5. 正文带空格与换行：`--` 之后的词按空格拼成一句
  const MULTI = "line one line two\nline three";
  const multi = await runCli([
    "send",
    "--ai-zen-dir",
    DATA_ROOT,
    "--session",
    NAME,
    "--priority",
    "low",
    "--",
    "line",
    "one",
    "line two\nline three",
  ]);
  check(
    "5.1 几个词拼成一句 → 退出码 0",
    multi.code === 0,
    0,
    `${String(multi.code)} / ${multi.stderr}`,
  );
  const multiLanded = await until(
    async () => (await history()).find((m) => m.role === "user" && textOf(m.content) === MULTI),
    "5.2 落进历史的是那一整句（含换行）",
  );
  check(
    "5.2 落进历史的是那一整句（含换行）",
    multiLanded !== undefined,
    JSON.stringify(MULTI),
    "没有",
  );

  // 6. 正文里的 `--help` 不吞：它是要投出去的字
  const asksHelp = await runCli([
    "send",
    "--ai-zen-dir",
    DATA_ROOT,
    "--session",
    NAME,
    "--",
    "真不知道就敲 --help",
  ]);
  check(
    "6.1 正文里的 --help 不当用法 → 退出码 0",
    asksHelp.code === 0,
    0,
    `${String(asksHelp.code)} / ${asksHelp.stderr}`,
  );
  check(
    "6.2 投出去的是那一句，不是一份用法",
    !asksHelp.stdout.includes("usage: agents-host") &&
      typeof receiptOf(asksHelp.stdout)?.messageId === "string",
    "一行 JSON 回执",
    JSON.stringify(asksHelp.stdout),
  );

  // 7. 会话不在
  const nowhere = await runCli([
    "send",
    "--ai-zen-dir",
    DATA_ROOT,
    "--session",
    "no-such-session",
    "--",
    BODY,
  ]);
  check("7.1 会话不在 → 退出码非 0", nowhere.code === 1, 1, nowhere.code);
  check(
    "7.2 会话不在 → 那一句说清这一台宿主上没有那一段",
    nowhere.stderr.includes("has no session with that id or name"),
    "一句说清没有那一段",
    JSON.stringify(nowhere.stderr),
  );
  check(
    "7.3 会话不在 → stdout 一个字节都没有",
    nowhere.stdout === "",
    "",
    JSON.stringify(nowhere.stdout),
  );

  // 8. 会话在、但没有活 agent（建了行、没唤醒）
  const { session: quiet } = await api["session.create"].mutate({ workspaceId: workspace.id });
  const dead = await runCli(["send", "--ai-zen-dir", DATA_ROOT, "--session", quiet.id, "--", BODY]);
  check("8.1 没有活 agent → 退出码非 0", dead.code === 1, 1, dead.code);
  check(
    "8.2 没有活 agent → 那一句说清先叫醒它",
    dead.stderr.includes("no agent is running it"),
    "一句说清没有活 agent",
    JSON.stringify(dead.stderr),
  );
  check(
    "8.3 与「会话不在」不是同一句",
    dead.stderr !== nowhere.stderr,
    "两句不同的错",
    JSON.stringify(dead.stderr),
  );
  check(
    "8.4 没有活 agent → stdout 一个字节都没有",
    dead.stdout === "",
    "",
    JSON.stringify(dead.stdout),
  );
  const listed = (await api["session.list"].query({})).sessions.find(
    (row) => row.sessionId === quiet.id,
  );
  check(
    "8.5 投递不复活会话：投完它还是死的",
    listed?.alive === false,
    false,
    String(listed?.alive),
  );

  // 9. 输入闸关着
  await api["session.gates"].mutate({ sessionId: named.id, inputPaused: true });
  const gated = await runCli(["send", "--ai-zen-dir", DATA_ROOT, "--session", NAME, "--", BODY]);
  check("9.1 输入闸关着 → 退出码非 0", gated.code === 1, 1, gated.code);
  check(
    "9.2 输入闸关着 → 那一句说清闸关着",
    gated.stderr.includes("the input gate is closed"),
    "一句说清输入闸关着",
    JSON.stringify(gated.stderr),
  );
  check(
    "9.3 与另外两句都不是同一句",
    gated.stderr !== dead.stderr && gated.stderr !== nowhere.stderr,
    "第三句错",
    JSON.stringify(gated.stderr),
  );
  check(
    "9.4 输入闸关着 → stdout 一个字节都没有",
    gated.stdout === "",
    "",
    JSON.stringify(gated.stdout),
  );
  await api["session.gates"].mutate({ sessionId: named.id, inputPaused: false });
  const reopened = await runCli([
    "send",
    "--ai-zen-dir",
    DATA_ROOT,
    "--session",
    NAME,
    "--",
    "闸开回来了",
  ]);
  check(
    "9.5 闸开回来之后同一段照样收得进",
    reopened.code === 0,
    0,
    `${String(reopened.code)} / ${reopened.stderr}`,
  );

  // 10. 同名的两段：报错并点名，不挑一个
  await api["session.rename"].mutate({ sessionId: named.id, name: SHARED_NAME });
  await api["session.rename"].mutate({ sessionId: quiet.id, name: SHARED_NAME });
  const shared = await runCli([
    "send",
    "--ai-zen-dir",
    DATA_ROOT,
    "--session",
    SHARED_NAME,
    "--",
    BODY,
  ]);
  check("10.1 同名的两段 → 退出码非 0", shared.code === 1, 1, shared.code);
  check(
    "10.2 那一句点名那两个 id",
    shared.stderr.includes(named.id) && shared.stderr.includes(quiet.id),
    `${named.id} 与 ${quiet.id}`,
    JSON.stringify(shared.stderr),
  );
  check(
    "10.3 那一句说清「同名」这件事",
    shared.stderr.includes("share that name"),
    "一句说清同名的多于一段",
    JSON.stringify(shared.stderr),
  );
  check(
    "10.4 同名多段 → stdout 一个字节都没有",
    shared.stdout === "",
    "",
    JSON.stringify(shared.stdout),
  );

  // 11. 用法错：退出码 2，stdout 一个字都不写
  const usage = [
    ["send", "--ai-zen-dir", DATA_ROOT, "--session", SHARED_NAME, "没有分隔符的正文"],
    ["send", "--ai-zen-dir", DATA_ROOT, "--session", SHARED_NAME, "--"],
    [
      "send",
      "--ai-zen-dir",
      DATA_ROOT,
      "--session",
      SHARED_NAME,
      "--priority",
      "urgent",
      "--",
      BODY,
    ],
    ["send", "--ai-zen-dir", DATA_ROOT, "--", BODY],
  ];
  for (const [at, args] of usage.entries()) {
    const refused = await runCli(args);
    check(
      `11.${at + 1} 用法错 ${JSON.stringify(args.slice(2))} → 退出码 2 且 stdout 为空`,
      refused.code === 2 && refused.stdout === "",
      2,
      `${String(refused.code)} / ${JSON.stringify(refused.stdout)}`,
    );
  }
} catch (cause) {
  failures.push("脚本自己炸了");
  console.log(
    `FAIL 脚本自己炸了：${cause instanceof Error ? (cause.stack ?? cause.message) : String(cause)}`,
  );
} finally {
  await connected?.close().catch(() => {});
  if (host !== undefined) await stopHost(host.child);
  await fake?.close().catch(() => {});
  await rm(DATA_ROOT, { recursive: true, force: true });
  await rm(EMPTY_ROOT, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.log(`${failures.length} checks failed: ${failures.join(", ")}`);
  process.exit(1);
}
console.log("all checks passed");
