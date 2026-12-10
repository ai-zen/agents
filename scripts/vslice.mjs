/**
 * 纵切自验：起一台假模型端点与一台真宿主，走十一段 —— 空表、建会话、没唤醒就投递被拒、
 * 叫醒之后一段完整的流、同一段会话上再投一句的第二段流，关掉宿主再起一台看行还在不在原处，
 * 投递自己的身份与重投：那句话带着 messageId 上流、落进历史，同一把幂等键重投不产生第二条，
 * 关掉再打开：上一次说过的话与还没被取走的那几句都要回来，那几句自己接着跑，
 * 停与关：取消一轮、关掉一段会话，看订阅的收尾、列表上的死活与留在原处的历史，
 * 第十段看「这段会话用哪个模型」：换一份独立的数据根，三级解析落在行上，建不出来就不落行，
 * 第十一段看会话行的改写：改名、置顶、换模型，以及列表视图上那两格（在干什么、排着几条），
 * 第十二段看自动起名：第一轮答完之后名字自己换掉时刻串，用户改过的名字不再被碰，点名重起走一条过程，
 * 第十三段看撤回：撤到自己说过的某一条之前，那一条与它之后的全部消息硬删，正文回填给客户端，
 * 第十四段看删除级联：删一段会话之前先读代价，删会话与删项目连带把三条账划干净，磁盘一个字节不碰，
 * 第十五段看素材：看图落一份素材、代价上数得出来、引用归零才把字节删掉（别处还指着就不删），
 * 第十六段看状态那一格：一轮跑到一半时投一句，状态仍是「在跑」，新挂的订阅先报「在跑」，
 * 第十七段看两道闸：输出闸关着不取新活、输入闸关着不收新话，中断落在「输出闸关」上，
 * 第十八段看通知：写进去、落库（同一份数据根的第二台宿主读得到）、按会话清，会话级的那一条上流、
 * 全局的那几条不上流，
 * 第十九段看硬线：用量越过 guard 线的那一次请求根本不发出去（假端点 0 请求、历史里没有回话、
 * 一条 permanent 的会话内通知上流），把线改大之后同一段会话照常跑完，
 * 第二十段看队列里的一条投递：急缓两档都看得见（`session.inbox`）、急档先跑、`session.clearInbox`
 * 清得掉（活着与死着都清），重启之后那几行带着档位回来，
 * 第二十一段看会话控制那三处：思考档位只能落在那台模型声明的表里、换模型把旧档位清空、
 * 关闭之前那两个数（在跑没有、排队几条）从列表那一行读得到。
 *
 * 端口从宿主的 stderr 读，不猜时序；二十一段都过退出码 0，任何一条不过退出码 1，期望与实际都打出来。
 * 第四、五段只挂一条订阅：流跟着会话走，不跟着某一次订阅走 —— 第二句不重订，它还得在同一条流上出现。
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createTRPCClient, createWSClient, wsLink } from "@trpc/client";

import { startFakeLlm } from "../packages/fake-llm/dist/index.js";
import { App, MemoryBlobs, SqliteStore } from "../packages/sdk/dist/index.js";
// 订阅那一条流不经过宿主：这一段要看的那一片只在这个进程里发生，走的是与 `session.update`
// 同一条生成器与同一份帧校验
import { sessionUpdateFrameSchema, sessionUpdates } from "../packages/sdk/dist/session/updates.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_ROOT = "/tmp/vslice-root";
const PROJECT_DIR = resolve(DATA_ROOT, "proj");
const DATABASE_FILE = resolve(DATA_ROOT, "ai-zen.v2.db");
/** 第十段自己的一份数据根：它的配置与定义不能与前九段那份库混在一起 */
const MODEL_ROOT = "/tmp/vslice-root-model";
const MODEL_CONFIG_FILE = resolve(MODEL_ROOT, "config.json");
const MODEL_AGENT_FILE = resolve(MODEL_ROOT, "agents", "agent-a.json");
/** 第十段的两条模型：不同的 id 才看得出这一行走的是哪一级 */
const MODEL_A = "vslice-model-a";
const MODEL_B = "vslice-model-b";
/** 第十一段自己的数据根：两条 modelName 不同的模型，换模型前后的请求体才分得出来 */
const EDIT_ROOT = "/tmp/vslice-root-edit";
const EDIT_PROJECT_DIR = resolve(EDIT_ROOT, "proj");
const EDIT_CONFIG_FILE = resolve(EDIT_ROOT, "config.json");
const EDIT_MODEL_A = "edit-model-a";
const EDIT_MODEL_B = "edit-model-b";
/** 两条模型出网时用的名字：与配置里的 id 不同，才能证明换的是执行体手里那一台 */
const WIRE_A = "edit-a";
const WIRE_B = "edit-b";
const REPLY = "你好，这是第一句。";
/** 第十二段自己的数据根与假端点：起名那几次请求要按序回不同的东西，共用一台会把队列搅乱 */
const TITLE_ROOT = "/tmp/vslice-root-title";
const TITLE_PROJECT_DIR = resolve(TITLE_ROOT, "proj");
const TITLE_CONFIG_FILE = resolve(TITLE_ROOT, "config.json");
const TITLE_MODEL = "title-model";
/** 假端点回的三个标题：一个带引号与句末标点、一个带书名号、一个什么都当不成名字 */
const TITLE_ANSWER_A = "“会话起名的第一版标题。”";
const TITLE_NAME_A = "会话起名的第一版标题";
const TITLE_ANSWER_B = "「第二个标题」";
const TITLE_NAME_B = "第二个标题";
const TITLE_ANSWER_BAD = "……";
/** 第十三段自己的数据根：撤回要动库里那几行，与前面几段那份库分开放 */
const REWIND_ROOT = "/tmp/vslice-root-rewind";
const REWIND_PROJECT_DIR = resolve(REWIND_ROOT, "proj");
const REWIND_CONFIG_FILE = resolve(REWIND_ROOT, "config.json");
const REWIND_MODEL = "rewind-model";
/** 第十四段自己的数据根：删项目要连带删它名下的会话，与前面几段那份库分开放 */
const CASCADE_ROOT = "/tmp/vslice-root-cascade";
const CASCADE_PROJECT_DIR = resolve(CASCADE_ROOT, "proj");
const CASCADE_CONFIG_FILE = resolve(CASCADE_ROOT, "config.json");
const CASCADE_MODEL = "cascade-model";
/** 第十五段自己的数据根：素材与字节的回收，与前面几段那些库分开放 */
const ASSET_ROOT = "/tmp/vslice-root-asset";
const ASSET_PROJECT_DIR = resolve(ASSET_ROOT, "proj");
const ASSET_CONFIG_FILE = resolve(ASSET_ROOT, "config.json");
const ASSET_AGENT_FILE = resolve(ASSET_ROOT, "agents", "asset-agent.json");
const ASSET_AGENT_ID = "asset-agent";
const ASSET_MODEL = "asset-model";
const ASSET_PICTURE = resolve(ASSET_PROJECT_DIR, "picture.png");
/** 1×1 的 PNG：形状合法、字节几十个，看图那一把认得出它的类型 */
const ASSET_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
/** 第十六段自己的数据根：一轮卡在端点上时再投一句，看状态那一格给的是什么 */
const STATE_ROOT = "/tmp/vslice-root-state";
const STATE_PROJECT_DIR = resolve(STATE_ROOT, "proj");
const STATE_CONFIG_FILE = resolve(STATE_ROOT, "config.json");
const STATE_MODEL = "state-model";
/** 第十八段自己的数据根：通知要跨一次宿主重启读回来，与前面几段那些库分开放 */
const NOTICE_ROOT = "/tmp/vslice-root-notice";
const NOTICE_PROJECT_DIR = resolve(NOTICE_ROOT, "proj");
const NOTICE_CONFIG_FILE = resolve(NOTICE_ROOT, "config.json");
const NOTICE_DATABASE_FILE = resolve(NOTICE_ROOT, "ai-zen.v2.db");
const NOTICE_MODEL = "notice-model";
/** 第十九段自己的数据根：硬线要在真宿主里拦一次，与前面几段那些库分开放 */
const GUARD_ROOT = "/tmp/vslice-root-guard";
const GUARD_PROJECT_DIR = resolve(GUARD_ROOT, "proj");
const GUARD_CONFIG_FILE = resolve(GUARD_ROOT, "config.json");
const GUARD_AGENT_FILE = resolve(GUARD_ROOT, "agents", "guarded-agent.json");
const GUARD_AGENT_ID = "guarded-agent";
const GUARD_MODEL = "guard-model";
/** 第二十段自己的数据根：队列的账要跨重启读回来 */
const INBOX_ROOT = "/tmp/vslice-root-inbox";
const INBOX_PROJECT_DIR = resolve(INBOX_ROOT, "proj");
const INBOX_CONFIG_FILE = resolve(INBOX_ROOT, "config.json");
const INBOX_MODEL = "inbox-model";
/** 第二十一段自己的数据根：一条声明了档位表的模型，与一条一条都没声明的 */
const LEVELS_ROOT = "/tmp/vslice-root-levels";
const LEVELS_PROJECT_DIR = resolve(LEVELS_ROOT, "proj");
const LEVELS_CONFIG_FILE = resolve(LEVELS_ROOT, "config.json");
const LEVELS_MODEL = "levels-model";
const PLAIN_MODEL = "plain-model";
/** 那条模型声明的三档：合法值报一个，非法值拿一个它没有的 */
const LEVELS = ["off", "low", "high"];
/** 定义上那条线：假端点回的用量是 21，这条线压到 10 就撞；改大之后同一段会话照常跑 */
const GUARD_LINE = 10;
const GUARD_LINE_RAISED = 1_000_000;
/** 项目目录里那个文件：删项目不许把它删掉 */
const CASCADE_KEPT_FILE = resolve(CASCADE_PROJECT_DIR, "note.txt");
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
 * 数据根与模型两样都由参数给：第十段要用另一份数据根，其中一台宿主刻意不接假端点。
 */
function startHost(baseUrl, dataRoot = DATA_ROOT) {
  const env = { ...process.env };
  // 继承来的那两格先删掉：留着它，上一条命令跑过一次之后这台宿主就多了一台不该用的模型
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

/**
 * 数据根上那一份库：行落了盘之后重跑，第 1 段会看到上一次留下的行。
 * 每次从一份空库开始，第 1 段那句「空表」才是真的空表。
 */
async function resetDatabase() {
  for (const suffix of ["", "-wal", "-shm"]) {
    await rm(`${DATABASE_FILE}${suffix}`, { force: true });
  }
}

/** 往一个文件写一份 JSON：目录不在就一起建出来 */
async function writeJson(file, value) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/**
 * 第十段的现场：一个指向假端点的端点、两条指向它的模型、一条绑了第二台模型的定义。
 * 两条模型是故意的：两个 id 相同的话，第 2 步看不出这一行走的是定义那一级还是全局默认那一级。
 * 传 null 的那一层就不写进文件：盘上真实的缺口正是少一格，而不是写一个 null。
 */
async function writeModelRoot(baseUrl, options) {
  const endpointId = "vslice-endpoint";
  await writeJson(MODEL_CONFIG_FILE, {
    endpoints: [
      {
        id: endpointId,
        name: "Vslice fake endpoint",
        apiKey: "vslice",
        baseUrl,
        description: "The fake endpoint of this run",
      },
    ],
    models: [MODEL_A, MODEL_B].map((id) => ({
      id,
      name: id,
      endpointId,
      modelName: "fake-model",
      family: "chat-completions",
      vision: false,
    })),
    ...(options.defaultModel === null ? {} : { defaultModel: options.defaultModel }),
    language: "zh",
  });
  await writeJson(MODEL_AGENT_FILE, {
    id: "agent-a",
    name: "Agent A",
    description: "An agent bound to its own model",
    permissions: {
      tools: { allow: ["*"] },
      skills: { allow: ["*"] },
      mcps: { allow: ["*"] },
      subagents: { allow: ["*"] },
    },
    createdAt: "2026-12-10T00:00:00.000Z",
    updatedAt: "2026-12-10T00:00:00.000Z",
    ...(options.agentModelId === null ? {} : { modelId: options.agentModelId }),
  });
}

/**
 * 第十一段的现场：一个端点、两条 id 与出网名都不同的模型，全局默认指着第一条。
 * 两条模型的名字不同是必须的：只改行上的 `modelId`、执行体手里仍旧是旧那台时，请求体里那个
 * `${WIRE_A}` 与 `${WIRE_B}` 不会变，判据就看不出问题在哪。
 */
async function writeEditRoot(baseUrl) {
  const endpointId = "vslice-edit-endpoint";
  await writeJson(EDIT_CONFIG_FILE, {
    endpoints: [
      {
        id: endpointId,
        name: "Vslice edit endpoint",
        apiKey: "vslice",
        baseUrl,
        description: "The fake endpoint of this run",
      },
    ],
    models: [
      { id: EDIT_MODEL_A, name: "Edit A", endpointId, modelName: WIRE_A },
      { id: EDIT_MODEL_B, name: "Edit B", endpointId, modelName: WIRE_B },
    ].map((model) => ({ ...model, family: "chat-completions", vision: false })),
    defaultModel: EDIT_MODEL_A,
    language: "zh",
  });
}

/**
 * 第十二段的现场：一个端点、一条模型，全局默认指着它 —— 起名那一趟用行上那台模型，
 * 行上那台就来自这里。
 */
async function writeTitleRoot(baseUrl) {
  const endpointId = "vslice-title-endpoint";
  await writeJson(TITLE_CONFIG_FILE, {
    endpoints: [
      {
        id: endpointId,
        name: "Vslice title endpoint",
        apiKey: "vslice",
        baseUrl,
        description: "The fake endpoint of the titling run",
      },
    ],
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
    defaultModel: TITLE_MODEL,
    language: "zh",
  });
}

/**
 * 第十三段的现场：一个端点、一条模型，全局默认指着它。
 * 这一段的会话在投递之前先自己起个名字，自动起名就不来这一趟，历史与请求都只属于撤回。
 */
async function writeRewindRoot(baseUrl) {
  const endpointId = "vslice-rewind-endpoint";
  await writeJson(REWIND_CONFIG_FILE, {
    endpoints: [
      {
        id: endpointId,
        name: "Vslice rewind endpoint",
        apiKey: "vslice",
        baseUrl,
        description: "The fake endpoint of the rewind run",
      },
    ],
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
    defaultModel: REWIND_MODEL,
    language: "zh",
  });
}

/**
 * 第十四段的现场：一个端点、一条模型，全局默认指着它。
 * 这一段的会话在投递之前先自己起个名字，自动起名就不来这一趟。
 */
async function writeCascadeRoot(baseUrl) {
  const endpointId = "vslice-cascade-endpoint";
  await writeJson(CASCADE_CONFIG_FILE, {
    endpoints: [
      {
        id: endpointId,
        name: "Vslice cascade endpoint",
        apiKey: "vslice",
        baseUrl,
        description: "The fake endpoint of the delete run",
      },
    ],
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
    defaultModel: CASCADE_MODEL,
    language: "zh",
  });
}

/**
 * 第十五段的现场：一个端点、一条收图的模型、一条放行全部工具的定义。
 * `vision: true` 是必须的：`view_image` 只在收图的模型面前出现（装配那一道判的是这一格）。
 */
async function writeAssetRoot(baseUrl) {
  const endpointId = "vslice-asset-endpoint";
  await writeJson(ASSET_CONFIG_FILE, {
    endpoints: [
      {
        id: endpointId,
        name: "Vslice asset endpoint",
        apiKey: "vslice",
        baseUrl,
        description: "The fake endpoint of the asset run",
      },
    ],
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
    defaultModel: ASSET_MODEL,
    language: "zh",
  });
  await writeJson(ASSET_AGENT_FILE, {
    id: ASSET_AGENT_ID,
    name: "Asset agent",
    permissions: { allow: { tools: ["*"], skills: [], subagents: [], mcps: [] } },
  });
}

/**
 * 第十六段的现场：一个端点、一条模型，全局默认指着它。
 * 这一段没有定义、也不碰工具，只看「在跑」与「排队」两个事实怎么落在状态那一格上。
 */
async function writeStateRoot(baseUrl) {
  const endpointId = "vslice-state-endpoint";
  await writeJson(STATE_CONFIG_FILE, {
    endpoints: [
      {
        id: endpointId,
        name: "Vslice state endpoint",
        apiKey: "vslice",
        baseUrl,
        description: "The fake endpoint of the state run",
      },
    ],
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
    defaultModel: STATE_MODEL,
    language: "zh",
  });
}

/**
 * 第十八段的现场：一个端点、一条模型，全局默认指着它。通知本身不花请求，这一段只要行与配置
 * 都在同一份数据根上。
 */
async function writeNoticeRoot(baseUrl) {
  const endpointId = "vslice-notice-endpoint";
  await writeJson(NOTICE_CONFIG_FILE, {
    endpoints: [
      {
        id: endpointId,
        name: "Vslice notice endpoint",
        apiKey: "vslice",
        baseUrl,
        description: "The fake endpoint of the notice run",
      },
    ],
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
    defaultModel: NOTICE_MODEL,
    language: "zh",
  });
}

/**
 * 第十八段就地起的那一份根：写入通知的一方是宿主自己，线上没有哪条过程能替客户端写一条，
 * 所以这一段用同一份数据根（同一份库、同一份配置）自己写。它读到与写到的是宿主读到与写到的
 * 那几行 —— 库是同一个文件，不是另一份副本。
 */
function openNoticeApp() {
  return new App({
    store: new SqliteStore(NOTICE_DATABASE_FILE),
    blobs: new MemoryBlobs(),
    config: {
      // 读的就是宿主读的那一份文件：两边的模型解析因此不可能对不上
      read: async () => JSON.parse(readFileSync(NOTICE_CONFIG_FILE, "utf8")),
      write: async () => {},
    },
    paths: {
      dataRoot: NOTICE_ROOT,
      databaseFile: NOTICE_DATABASE_FILE,
      blobDir: resolve(NOTICE_ROOT, "assets"),
      configFile: NOTICE_CONFIG_FILE,
      agentsDir: resolve(NOTICE_ROOT, "agents"),
    },
  });
}

/**
 * 第十九段的现场：一个端点、一条模型，全局默认指着它，另加一条定义了硬线的助手。
 * `guard` 那一条线是这一段的全部戏：假端点回的用量是 21，线在 10 之下就撞。
 */
async function writeGuardRoot(baseUrl, guard) {
  const endpointId = "vslice-guard-endpoint";
  await writeJson(GUARD_CONFIG_FILE, {
    endpoints: [
      {
        id: endpointId,
        name: "Vslice guard endpoint",
        apiKey: "vslice",
        baseUrl,
        description: "The fake endpoint of the guard run",
      },
    ],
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
    defaultModel: GUARD_MODEL,
    language: "zh",
  });
  await writeJson(GUARD_AGENT_FILE, {
    id: GUARD_AGENT_ID,
    name: "Guarded agent",
    permissions: { allow: { tools: ["*"], skills: [], subagents: [], mcps: [] } },
    tokenThresholds: { handoff: 400_000, guard },
  });
}

/**
 * 第二十段的现场：一个端点、一条模型，全局默认指着它。这一段看的是队列本身：两条档位、
 * 排队区看得见、`/free` 清得掉，所以不需要定义与工具。
 */
async function writeInboxRoot(baseUrl) {
  const endpointId = "vslice-inbox-endpoint";
  await writeJson(INBOX_CONFIG_FILE, {
    endpoints: [
      {
        id: endpointId,
        name: "Vslice inbox endpoint",
        apiKey: "vslice",
        baseUrl,
        description: "The fake endpoint of the inbox run",
      },
    ],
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
    defaultModel: INBOX_MODEL,
    language: "zh",
  });
}

/**
 * 第二十一段的现场：两条模型指向同一个端点，一条声明了三档思考深度，一条一档都没声明。
 * 档位表写在配置里（`reasoningLevels`），会话行上的那一格是用户选的那个值。
 */
async function writeLevelsRoot(baseUrl) {
  const endpointId = "vslice-levels-endpoint";
  await writeJson(LEVELS_CONFIG_FILE, {
    endpoints: [
      {
        id: endpointId,
        name: "Vslice levels endpoint",
        apiKey: "vslice",
        baseUrl,
        description: "The fake endpoint of the levels run",
      },
    ],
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
    defaultModel: LEVELS_MODEL,
    language: "zh",
  });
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

/**
 * 等到某一件事成立：每次探询现问一次，成立时交回那个值，超时抛。
 * 起名是宿主自己在后台跑完的，名字什么时候落库不由脚本决定，只能问「现在是什么样」。
 */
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

/** 一条历史里那句话：这一笔的块只有文本块 */
function textOf(entry) {
  return entry.content.map((block) => block.text).join("");
}

/**
 * 一条通知的那七格，按固定次序取。
 * 逐格比而不是直接 `JSON.stringify`：写进去的那一行与过线回来的那一份键序不同（校验 schema
 * 按自己的次序重建对象），键序不同不等于两条通知不同。
 */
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
let hostD;
let hostE;
let hostF;
let hostG;
let hostH;
let hostI;
let hostJ;
let hostK;
/** 第十八段的两台宿主：通知要跨一次重启读回来，第二台读的是同一个数据根 */
let hostM;
let hostN;
/** 第十九段的两台宿主：改完定义上的那条线之后重启，看同一段会话下一轮怎么跑 */
let hostO;
let hostP;
/** 第二十段的两台宿主：队列的账要跨重启读回来，第二台读的是同一个数据根 */
let hostQ;
let hostR;
/** 第二十一段那一台 */
let hostS;
let titleFake;
let assetFake;
let stateFake;
let noticeFake;
let guardFake;
let inboxFake;
let levelsFake;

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

  // 取消落在「输出闸关」上（账 2.4）：不按继续的话，再投一句只会排在队列里
  await clientC["session.continue"].mutate({ sessionId: ninthId });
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

  // 10 这段会话用哪个模型：三级解析只有一处，建会话不再落半成品
  await rm(MODEL_ROOT, { recursive: true, force: true });
  await writeModelRoot(fake.url, { defaultModel: MODEL_A, agentModelId: MODEL_B });

  hostD = startHost(fake.url, MODEL_ROOT);
  const urlD = await hostD.url;
  console.log(`host D ${urlD} (data root ${MODEL_ROOT})`);

  const wsClientD = createWSClient({ url: urlD });
  stops.push(() => wsClientD.close());
  const clientD = createTRPCClient({ links: [wsLink({ client: wsClientD })] });

  const modelProject = resolve(MODEL_ROOT, "proj");
  await mkdir(modelProject, { recursive: true });
  const projectD = await clientD["workspace.ensure"].mutate({ cwd: modelProject });

  // 10.1 会话没有覆盖、也没有指名定义：落在配置里的 defaultModel 上
  const plain = await clientD["session.create"].mutate({ workspaceId: projectD.workspace.id });
  console.log(`session.create (no agentId) -> ${JSON.stringify(plain.session)}`);
  check(
    `10.1 不带 agentId：行上的 modelId 是配置里的 defaultModel "${MODEL_A}"`,
    plain.session.modelId === MODEL_A,
    `modelId "${MODEL_A}"`,
    `modelId ${JSON.stringify(plain.session.modelId)}`,
  );

  // 10.2 指名一条绑了模型的定义：定义那一级压过全局默认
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

  // 10.3 指名一条不存在的定义：被拒，且一行都不落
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

  // 10.4 全局默认与定义上的模型都拿掉：建不出来，句子点名缺的是哪一级
  await writeModelRoot(fake.url, { defaultModel: null, agentModelId: null });
  await stopHost(hostD);
  console.log(
    "host D stopped (same data root, now without defaultModel and without the agent's modelId)",
  );

  hostE = startHost(undefined, MODEL_ROOT);
  const urlE = await hostE.url;
  console.log(`host E ${urlE} (same data root, no model in the environment)`);

  const wsClientE = createWSClient({ url: urlE });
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
      unresolvedSentence.includes('agent "agent-a" has no modelId') &&
      unresolvedSentence.includes("no defaultModel"),
    'a rejected create with hostCode "model-missing" and a sentence naming the agent and the defaultModel',
    unresolved === undefined
      ? "no error, the session was created"
      : `hostCategory ${JSON.stringify(unresolvedData.hostCategory)} hostCode ${JSON.stringify(unresolvedData.hostCode)} message ${JSON.stringify(unresolvedSentence)}`,
  );

  // 10.5 唤醒走的是行上的模型：配置里已经没有 defaultModel，这一段的行上还写着 MODEL_B
  const requestsBeforeTenth = fake.requests.length;
  const wokeBound = await clientE["session.wake"].mutate({ sessionId: bound.session.id });
  const tenthStream = subscribeUpdates(clientE, bound.session.id);
  await tenthStream.until(
    () => tenthStream.updates.length > 0,
    "the snapshot frame of the tenth session",
  );
  // 自动起名会在这一轮之后另发一次请求：这一段先自己给它起个名字，请求数才只属于这一轮
  await clientE["session.rename"].mutate({ sessionId: bound.session.id, name: "第十段的那一段" });
  await clientE["session.push"].mutate({ sessionId: bound.session.id, text: "第十段的一句话" });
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
  /**
   * 这一段只看一轮之内的片：最前面那一条是快照，投递那一句自己的 `user_message` 落在 running
   * 之前，两者都不属于「一段流该有的四样」。
   */
  const tenthFrames = tenthStream.updates
    .slice(0, tenthEnd + 1)
    .filter((update) => update.sessionUpdate !== "user_message");
  checkSegment(["10.6", "10.7", "10.8", "10.9"], tenthFrames.slice(1), REPLY);
  // 11 会话行的改写：改名、置顶、换模型，以及列表视图上那两格
  await rm(EDIT_ROOT, { recursive: true, force: true });
  await writeEditRoot(fake.url);

  hostF = startHost(fake.url, EDIT_ROOT);
  const urlF = await hostF.url;
  console.log(`host F ${urlF} (data root ${EDIT_ROOT})`);

  const wsClientF = createWSClient({ url: urlF });
  stops.push(() => wsClientF.close());
  const clientF = createTRPCClient({ links: [wsLink({ client: wsClientF })] });

  await mkdir(EDIT_PROJECT_DIR, { recursive: true });
  const projectF = await clientF["workspace.ensure"].mutate({ cwd: EDIT_PROJECT_DIR });

  const first = await clientF["session.create"].mutate({ workspaceId: projectF.workspace.id });
  const sessionA = first.session;
  console.log(`session.create (A) -> ${JSON.stringify(sessionA)}`);

  // 11.1 改名：交回的行与列表里都是新名字，来源落成 user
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

  // 后建的那一段更新：没有置顶时它排在最前，「置顶优先」这一条才有得比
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

  // 11.3 置顶：不给参数就翻转；置顶压过 updatedAt
  const pinnedOnce = await clientF["session.pin"].mutate({ sessionId: sessionA.id });
  console.log(`session.pin (no argument) -> ${JSON.stringify(pinnedOnce.session)}`);
  // A 置顶之后再把 B 的 updatedAt 推到更新：这样第一行是不是 A，只可能因为「置顶优先」
  await sleep(10);
  await clientF["session.rename"].mutate({ sessionId: sessionB.id, name: "后改名的 B" });
  const whilePinned = await clientF["session.list"].query({ workspaceId: projectF.workspace.id });
  const pinnedTwice = await clientF["session.pin"].mutate({ sessionId: sessionA.id });
  // 取消置顶本身就把 A 的 updatedAt 推到了最新：要看出「次序回到 updatedAt」，得再让 B 动一次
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

  // 11.4 换模型之前先跑一轮：这一轮走的是全局默认那一条
  await clientF["session.wake"].mutate({ sessionId: sessionA.id });
  const editStream = subscribeUpdates(clientF, sessionA.id);
  await editStream.until(
    () => editStream.updates.length > 0,
    "the snapshot frame of the eleventh session",
  );
  /** 这一段流上已经收尾了几轮：带结束原因的那一片有几条 */
  const turnsEnded = () =>
    editStream.updates.filter((update) => update.stopReason !== undefined).length;

  const requestsBeforeEdit = fake.requests.length;
  await clientF["session.push"].mutate({ sessionId: sessionA.id, text: "换模型之前的一句" });
  await editStream.until(() => turnsEnded() === 1, "the turn before the model swap");
  const bodyBefore = fake.requests.at(-1)?.body ?? {};
  check(
    `11.4 换模型之前那一轮请求体里的 model 是 "${WIRE_A}"：这一段起手走的是配置里的 defaultModel`,
    bodyBefore.model === WIRE_A && fake.requests.length === requestsBeforeEdit + 1,
    `model "${WIRE_A}" and one new request`,
    `model ${JSON.stringify(bodyBefore.model)} and ${fake.requests.length - requestsBeforeEdit} new requests`,
  );

  // 11.5 换模型：行上那一格换掉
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

  // 11.6 换完之后同一段会话接着跑，且这一轮请求体带的是新的那个名字
  await clientF["session.push"].mutate({ sessionId: sessionA.id, text: "换模型之后的一句" });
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

  // 让一轮卡在端点上、下一句压在队列里：换模型要发生在这个现场里，队列与历史一个字都不许丢
  const HELD = "被卡住的那一句";
  const QUEUED = "压在队列里的那一句";
  fake.hold(true);
  const requestsBeforeHold = fake.requests.length;
  await clientF["session.push"].mutate({ sessionId: sessionA.id, text: HELD });
  await editStream.until(
    () => fake.requests.length > requestsBeforeHold,
    "the held turn to reach the endpoint",
  );
  await clientF["session.push"].mutate({ sessionId: sessionA.id, text: QUEUED });

  // 11.8 排队那一刻的视图：醒着、在跑（队列里还压着一条），没唤醒的那一段三格都不是这个样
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

  // 换到另一条模型（换回起手那一条），此刻这一轮还卡着、下一句还压着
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
  /** 回话那一条在它那一轮开跑时就进了历史，所以它们落在两句用户消息之后，不与各自那一问相邻 */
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

  // 11.10 空名字：拒在写库之前，名字保持原样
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

  // 11.10 没唤醒的那一段：换模型只改行，不叫醒它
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
  // 12 自动起名：第一轮答完之后宿主自己起一个短名字，换掉建行那一刻的时刻串
  await rm(TITLE_ROOT, { recursive: true, force: true });
  titleFake = await startFakeLlm({
    port: 0,
    reply: { content: REPLY },
    // 按请求到达的顺序：第一句的回话、第一个标题、第二句的回话、另一段会话的回话、第二个标题、用不了的东西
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

  const wsClientG = createWSClient({ url: urlG });
  stops.push(() => wsClientG.close());
  const clientG = createTRPCClient({ links: [wsLink({ client: wsClientG })] });

  await mkdir(TITLE_PROJECT_DIR, { recursive: true });
  const projectG = await clientG["workspace.ensure"].mutate({ cwd: TITLE_PROJECT_DIR });

  /** 这一段在列表上的那一行：名字什么时候落库由宿主决定，所以只问「现在是什么样」 */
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
  /** 这一段流上已经收尾了几轮 */
  const titleTurns = () =>
    titleStream.updates.filter((update) => update.stopReason !== undefined).length;

  const FIRST_SENTENCE = "第十二段的第一句：这段会话在讲自动起名";
  await clientG["session.push"].mutate({ sessionId: sessionT.id, text: FIRST_SENTENCE });
  await titleStream.until(() => titleTurns() === 1, "the first turn of the twelfth session");

  // 12.1 第一轮答完之后，宿主自己把时刻串换成了模型给的标题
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

  // 12.2 起名那一趟是一次独立的一次性调用：请求里带着指令与那段正文，它自己的消息不进会话历史
  const titleBody = titleFake.requests[1]?.body ?? {};
  const titlePrompt = titleBody.messages?.[0]?.content ?? "";
  const titledHistory = await clientG["session.history"].query({ sessionId: sessionT.id });
  check(
    "12.2 起名是一次独立调用：第二个请求带的是指令加那段正文，会话历史仍然只有一问一答两条",
    titleFake.requests.length === 2 &&
      titlePrompt.includes(FIRST_SENTENCE) &&
      titlePrompt.includes("short title") &&
      titledHistory.messages.length === 2,
    "two requests, the second carrying the instruction and the excerpt, and two messages in the history",
    `${titleFake.requests.length} requests, prompt ${JSON.stringify(titlePrompt)}, ${titledHistory.messages.length} messages`,
  );

  // 12.3 用户说了第二句之后，名字不再变
  await clientG["session.push"].mutate({ sessionId: sessionT.id, text: "第十二段的第二句" });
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

  // 12.4 用户自己改过名字的那一段：自动起名不再碰它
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
  await clientG["session.push"].mutate({ sessionId: sessionU.id, text: "另一段会话的一句话" });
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

  // 12.5 点名重起一次：换成模型给的第二个标题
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

  // 12.6 模型这一轮回了一句用不了的东西：名字原样留着，回执说清为什么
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
  // 13 撤回：撤到自己说过的某一条之前，那一条与它之后的全部消息硬删
  await rm(REWIND_ROOT, { recursive: true, force: true });
  await writeRewindRoot(fake.url);

  hostH = startHost(fake.url, REWIND_ROOT);
  const urlH = await hostH.url;
  console.log(`host H ${urlH} (data root ${REWIND_ROOT})`);

  const wsClientH = createWSClient({ url: urlH });
  stops.push(() => wsClientH.close());
  const clientH = createTRPCClient({ links: [wsLink({ client: wsClientH })] });

  await mkdir(REWIND_PROJECT_DIR, { recursive: true });
  const projectH = await clientH["workspace.ensure"].mutate({ cwd: REWIND_PROJECT_DIR });

  const REWIND_FIRST = "撤回段的第一句";
  const REWIND_SECOND = "撤回段的第二句";
  const REWIND_AFTER = "撤回之后重发的一句";

  const bornFirst = await clientH["session.create"].mutate({ workspaceId: projectH.workspace.id });
  const sessionR = bornFirst.session;
  // 先自己起个名字：自动起名不来了，这个数据根上的请求与历史只属于撤回这件事
  await clientH["session.rename"].mutate({ sessionId: sessionR.id, name: "第十三段的那一段" });
  await clientH["session.wake"].mutate({ sessionId: sessionR.id });
  const rewindStream = subscribeUpdates(clientH, sessionR.id);
  await rewindStream.until(
    () => rewindStream.updates.length > 0,
    "the snapshot frame of the thirteenth session",
  );
  /** 这一段流上已经收尾了几轮 */
  const rewindTurns = () =>
    rewindStream.updates.filter((update) => update.stopReason !== undefined).length;

  await clientH["session.push"].mutate({ sessionId: sessionR.id, text: REWIND_FIRST });
  await rewindStream.until(() => rewindTurns() === 1, "the first turn of the thirteenth session");
  await clientH["session.push"].mutate({ sessionId: sessionR.id, text: REWIND_SECOND });
  await rewindStream.until(() => rewindTurns() === 2, "the second turn of the thirteenth session");

  const beforeRewind = await clientH["session.history"].query({ sessionId: sessionR.id });
  console.log(`session.history (before the rewind) -> ${JSON.stringify(beforeRewind.messages)}`);
  const askedFirst = beforeRewind.messages[0];
  check(
    "13.1 两轮跑完，历史是四条：问、答、问、答",
    beforeRewind.messages.length === 4 &&
      beforeRewind.messages[0]?.role === "user" &&
      textOf(beforeRewind.messages[0]) === REWIND_FIRST &&
      beforeRewind.messages[1]?.role === "assistant" &&
      beforeRewind.messages[2]?.role === "user" &&
      textOf(beforeRewind.messages[2]) === REWIND_SECOND &&
      beforeRewind.messages[3]?.role === "assistant",
    `four messages: "${REWIND_FIRST}", a reply, "${REWIND_SECOND}", a reply`,
    JSON.stringify(beforeRewind.messages),
  );

  const rewound = await clientH["session.rewind"].mutate({
    sessionId: sessionR.id,
    messageId: askedFirst.messageId,
  });
  console.log(`session.rewind -> ${JSON.stringify(rewound)}`);
  const afterRewind = await clientH["session.history"].query({ sessionId: sessionR.id });
  check(
    "13.2 撤回到第一句：content 就是那一句的正文块、removed 是 4，之后 session.history 是空的（硬删，没有空壳）",
    rewound.removed === 4 &&
      JSON.stringify(rewound.content) === JSON.stringify([{ type: "text", text: REWIND_FIRST }]) &&
      afterRewind.messages.length === 0,
    `removed 4, content [{ type: "text", text: "${REWIND_FIRST}" }] and an empty history`,
    `${JSON.stringify(rewound)} and ${JSON.stringify(afterRewind.messages)}`,
  );

  const removalFrame = await waitFor("the removal frame", () =>
    rewindStream.updates.find((update) => update.sessionUpdate === "_message_removed"),
  );
  check(
    '13.3 订阅上收到一片 "_message_removed"，messageId 就是被撤那条，removed 也是 4',
    removalFrame.messageId === askedFirst.messageId && removalFrame.removed === 4,
    `a "_message_removed" frame with messageId "${askedFirst.messageId}" and removed 4`,
    JSON.stringify(removalFrame),
  );

  await clientH["session.push"].mutate({ sessionId: sessionR.id, text: REWIND_AFTER });
  await rewindStream.until(() => rewindTurns() === 3, "the turn after the rewind");
  const afterAgain = await clientH["session.history"].query({ sessionId: sessionR.id });
  const againTail = rewindStream.updates.at(-1);
  check(
    "13.4 撤回之后同一段会话照样投得进、跑得完：收尾是 idle/end_turn，历史重新是一问一答",
    againTail?.sessionUpdate === "state_update" &&
      againTail.state === "idle" &&
      againTail.stopReason === "end_turn" &&
      afterAgain.messages.length === 2 &&
      textOf(afterAgain.messages[0]) === REWIND_AFTER &&
      afterAgain.messages[1]?.role === "assistant",
    'a last state_update with state "idle" and stopReason "end_turn", and two messages again',
    `tail ${JSON.stringify(againTail)}, messages ${JSON.stringify(afterAgain.messages)}`,
  );

  // 另一段：三个拒因各走一次
  const bornOther = await clientH["session.create"].mutate({ workspaceId: projectH.workspace.id });
  const sessionS = bornOther.session;
  await clientH["session.rename"].mutate({ sessionId: sessionS.id, name: "第十三段的另一段" });
  await clientH["session.wake"].mutate({ sessionId: sessionS.id });
  const otherStream = subscribeUpdates(clientH, sessionS.id);
  await otherStream.until(
    () => otherStream.updates.length > 0,
    "the snapshot frame of the other session",
  );
  /** 这一段流上已经收尾了几轮 */
  const otherTurns = () =>
    otherStream.updates.filter((update) => update.stopReason !== undefined).length;

  await clientH["session.push"].mutate({ sessionId: sessionS.id, text: "另一段的一句" });
  await otherStream.until(() => otherTurns() === 1, "the turn of the other session");
  const otherHistory = await clientH["session.history"].query({ sessionId: sessionS.id });
  const askedOther = otherHistory.messages[0];
  const answeredOther = otherHistory.messages.find((message) => message.role === "assistant");

  const onAssistant = await failureOf(() =>
    clientH["session.rewind"].mutate({
      sessionId: sessionS.id,
      messageId: answeredOther.messageId,
    }),
  );
  const onAssistantData = onAssistant?.data ?? {};
  check(
    '13.5 撤回点落在 assistant 那条上被拒：hostCategory "invalid-params"，句子说清只能落在用户自己说过的话上',
    onAssistant !== undefined &&
      onAssistantData.hostCategory === "invalid-params" &&
      typeof onAssistant.message === "string" &&
      onAssistant.message.includes("user message"),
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

  // 没唤醒的那一段：撤回不叫醒它
  const asleep = await clientH["session.create"].mutate({ workspaceId: projectH.workspace.id });
  const onAsleep = await failureOf(() =>
    clientH["session.rewind"].mutate({
      sessionId: asleep.session.id,
      messageId: askedOther.messageId,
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

  // 跑着：端点卡住那一轮，队列里还是空的
  fake.hold(true);
  const requestsBeforeHeld = fake.requests.length;
  await clientH["session.push"].mutate({ sessionId: sessionS.id, text: "卡住的那一句" });
  await otherStream.until(
    () => fake.requests.length > requestsBeforeHeld,
    "the held turn to reach the endpoint",
  );
  const busyWorking = await failureOf(() =>
    clientH["session.rewind"].mutate({ sessionId: sessionS.id, messageId: askedOther.messageId }),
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

  // 排队区压着：这一轮还卡着，再塞一句进队列
  await clientH["session.push"].mutate({ sessionId: sessionS.id, text: "压在队列里的一句" });
  const busyPending = await failureOf(() =>
    clientH["session.rewind"].mutate({ sessionId: sessionS.id, messageId: askedOther.messageId }),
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

  // 放开端点，让卡着的那一轮与压在队列里那句跑完：这一段会话在收尾时不该留一条挂着的连接
  fake.hold(false);
  await otherStream.until(() => otherTurns() === 3, "both turns of the other session to end");
  // 14 删除级联：先读代价，再删会话与项目，磁盘一个字节不碰
  await rm(CASCADE_ROOT, { recursive: true, force: true });
  await writeCascadeRoot(fake.url);

  hostI = startHost(fake.url, CASCADE_ROOT);
  const urlI = await hostI.url;
  console.log(`host I ${urlI} (data root ${CASCADE_ROOT})`);

  const wsClientI = createWSClient({ url: urlI });
  stops.push(() => wsClientI.close());
  const clientI = createTRPCClient({ links: [wsLink({ client: wsClientI })] });

  await mkdir(CASCADE_PROJECT_DIR, { recursive: true });
  const KEPT_TEXT = "删项目不该碰这个文件";
  await writeFile(CASCADE_KEPT_FILE, `${KEPT_TEXT}\n`, "utf8");
  const projectI = await clientI["workspace.ensure"].mutate({ cwd: CASCADE_PROJECT_DIR });

  // 第一段：跑完一轮就删掉
  const doomedBorn = await clientI["session.create"].mutate({ workspaceId: projectI.workspace.id });
  const doomed = doomedBorn.session;
  // 先自己起个名字：自动起名不来了，这一段的消息账只属于这几轮
  await clientI["session.rename"].mutate({ sessionId: doomed.id, name: "第十四段被删掉的那一段" });
  await clientI["session.wake"].mutate({ sessionId: doomed.id });
  const doomedStream = subscribeUpdates(clientI, doomed.id);
  await doomedStream.until(
    () => doomedStream.updates.length > 0,
    "the snapshot frame of the doomed session",
  );
  await clientI["session.push"].mutate({ sessionId: doomed.id, text: "被删掉那一段的一句话" });
  await doomedStream.until(
    () => turnEnd(doomedStream.updates, 0) !== undefined,
    "the turn of the doomed session",
  );

  // 第二段：跑完一轮，再让它有一句压在队列里，最后随项目一起删掉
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
    text: "随项目删掉那一段的第一句",
  });
  await cascadedStream.until(
    () => turnEnd(cascadedStream.updates, 0) !== undefined,
    "the first turn of the kept session",
  );

  // 端点先卡住：这一句被取走、那一句才压得进队列
  fake.hold(true);
  const requestsBeforeQueued = fake.requests.length;
  await clientI["session.push"].mutate({ sessionId: cascaded.id, text: "卡在端点上的那一句" });
  await cascadedStream.until(
    () => fake.requests.length > requestsBeforeQueued,
    "the held turn of the kept session",
  );
  await clientI["session.push"].mutate({ sessionId: cascaded.id, text: "压在队列里的那一句" });

  const doomedCost = await clientI["session.cost"].query({ sessionId: doomed.id });
  console.log(`session.cost (doomed) -> ${JSON.stringify(doomedCost)}`);
  check(
    "14.1 session.cost 交回这一段真实的消息条数 2（一问一答），assets 是 0：素材域没搬，这一格不猜",
    doomedCost.messages === 2 && doomedCost.assets === 0,
    "messages 2 and assets 0",
    JSON.stringify(doomedCost),
  );

  const cascadedCost = await clientI["session.cost"].query({ sessionId: cascaded.id });
  console.log(`session.cost (the second session) -> ${JSON.stringify(cascadedCost)}`);
  check(
    "14.2 还没跑完那两句也算在代价里：第二段 messages 是 4（一问一答 + 卡住那一句 + 压着那一句），assets 是 0",
    cascadedCost.messages === 4 && cascadedCost.assets === 0,
    "messages 4 and assets 0",
    JSON.stringify(cascadedCost),
  );

  const deletedDoomed = await clientI["session.delete"].mutate({ sessionId: doomed.id });
  console.log(`session.delete -> ${JSON.stringify(deletedDoomed)}`);
  check(
    "14.3 session.delete 交回的计数与代价对得上：messages 是 2、inbox 0、sessions 1",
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
    "14.5 workspace.remove 交回的计数与那一段的代价一致：sessions 1、messages 4、inbox 1",
    removedProject.sessions === 1 &&
      removedProject.messages === cascadedCost.messages &&
      removedProject.inbox === 1,
    `sessions 1, messages ${cascadedCost.messages} and inbox 1`,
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

  // 放开端点：那一段已被删掉，卡着的连接随它一起去
  fake.hold(false);

  // 15 素材域：看图落一份素材，代价上数得出来，引用归零才把字节删掉
  await rm(ASSET_ROOT, { recursive: true, force: true });
  await mkdir(ASSET_PROJECT_DIR, { recursive: true });
  await writeFile(ASSET_PICTURE, ASSET_PNG);
  // 三段会话各看一眼同一张图：三把工具调用、三句收尾，按序回
  const viewing = {
    toolCalls: [
      {
        id: "view-1",
        name: "view_image",
        arguments: JSON.stringify({ path_or_url: "picture.png" }),
      },
    ],
  };
  assetFake = await startFakeLlm({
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

  const wsClientJ = createWSClient({ url: urlJ });
  stops.push(() => wsClientJ.close());
  const clientJ = createTRPCClient({ links: [wsLink({ client: wsClientJ })] });
  const projectJ = await clientJ["workspace.ensure"].mutate({ cwd: ASSET_PROJECT_DIR });
  const blobFile = resolve(
    ASSET_ROOT,
    "assets",
    createHash("sha256").update(ASSET_PNG).digest("hex"),
  );
  const blobThere = () => statSync(blobFile, { throwIfNoEntry: false }) !== undefined;

  /** 一段会话：看一眼那张图，交回它自己那两回读到的代价 */
  async function viewingSession(name) {
    const born = await clientJ["session.create"].mutate({
      workspaceId: projectJ.workspace.id,
      agentId: ASSET_AGENT_ID,
    });
    // 先自己起个名字：自动起名会另发一次请求，把按序回复的那几个假端点搅乱
    await clientJ["session.rename"].mutate({ sessionId: born.session.id, name });
    const before = await clientJ["session.cost"].query({ sessionId: born.session.id });
    await clientJ["session.wake"].mutate({ sessionId: born.session.id });
    const stream = subscribeUpdates(clientJ, born.session.id);
    await stream.until(
      () => stream.updates.length > 0,
      "the snapshot frame of the viewing session",
    );
    await clientJ["session.push"].mutate({ sessionId: born.session.id, text: "看看这张图" });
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
  const blobCount = readdirSync(resolve(ASSET_ROOT, "assets")).length;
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

  // 16 状态那一格：一轮跑到一半时投一句，状态不许被盖成「排队」
  await rm(STATE_ROOT, { recursive: true, force: true });
  await mkdir(STATE_PROJECT_DIR, { recursive: true });
  stateFake = await startFakeLlm({ port: 0, reply: { content: "好" } });
  await writeStateRoot(stateFake.url);

  hostK = startHost(stateFake.url, STATE_ROOT);
  const urlK = await hostK.url;
  console.log(`host K ${urlK} (data root ${STATE_ROOT})`);

  const wsClientK = createWSClient({ url: urlK });
  stops.push(() => wsClientK.close());
  const clientK = createTRPCClient({ links: [wsLink({ client: wsClientK })] });
  const projectK = await clientK["workspace.ensure"].mutate({ cwd: STATE_PROJECT_DIR });

  const bornK = await clientK["session.create"].mutate({ workspaceId: projectK.workspace.id });
  const sessionK = bornK.session;
  // 先自己起个名字：自动起名会另发一次请求，把「哪一次是这一轮的请求」搅乱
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

  // 端点先卡住：这一轮停在请求上，一个字都还没吐出来
  stateFake.hold(true);
  const stateRequestsBeforeHold = stateFake.requests.length;
  await clientK["session.push"].mutate({ sessionId: sessionK.id, text: "第十六段第一句" });
  await stateStream.until(
    () =>
      stateFake.requests.length > stateRequestsBeforeHold && runningCount(stateStream.updates) > 0,
    "the first turn to start and reach the endpoint",
  );
  // 就在它跑着的时候投第二句：这一句排在队列里，等这一轮跑完才轮到
  await clientK["session.push"].mutate({ sessionId: sessionK.id, text: "第十六段第二句" });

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

  // 同一现场新挂一条订阅：快照必须说「在跑」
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

  // 放流：卡着的那一轮收尾，队列里那一句自己开跑
  stateFake.hold(false);
  await stateStream.until(
    () => turnEnd(stateStream.updates, 0) !== undefined,
    "the held turn to end",
  );
  const heldEnd = turnEnd(stateStream.updates, 0);
  const afterHeldEnd = () => stateStream.updates.slice(heldEnd + 1);
  console.log(
    `frames around the release -> ${JSON.stringify(stateStream.updates.slice(heldEnd, heldEnd + 3))}`,
  );
  check(
    "16.4 放流之后：先一条 state_update idle（stopReason 是 end_turn）收尾，紧接着自动开跑队列里那一句（running）",
    stateStream.updates[heldEnd].state === "idle" &&
      stateStream.updates[heldEnd].stopReason === "end_turn" &&
      afterHeldEnd()[0]?.sessionUpdate === "state_update" &&
      afterHeldEnd()[0].state === "running",
    "idle/end_turn followed by running",
    JSON.stringify(stateStream.updates.slice(heldEnd, heldEnd + 2)),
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

  // 整条流上数一遍：同一个状态不许连着报两次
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
    "16.6 不发重复状态：两条订阅上，state_update 的 state 都没有连着两次同一个值（idle→running→idle→running→idle 各一次）",
    seenEarly.frames >= 5 && seenEarly.twice.length === 0 && seenLate.twice.length === 0,
    "no two consecutive state_updates carrying the same state",
    JSON.stringify({ early: seenEarly, late: seenLate }),
  );

  // 17 两道闸：输出闸关着不取新活，输入闸关着不收新话
  /** 这一段会话在列表里的那一行 */
  const viewOfK = async () =>
    (await clientK["session.list"].query({ workspaceId: projectK.workspace.id })).sessions.find(
      (view) => view.id === sessionK.id,
    );
  /** 一次请求里的人话，按历史次序 */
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

  await clientK["session.push"].mutate({ sessionId: sessionK.id, text: "闸后第一句" });
  await clientK["session.push"].mutate({ sessionId: sessionK.id, text: "闸后第二句" });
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
    '17.2 闸关着投两句：假端点 0 请求，列表那一行是 state "idle"、queued 2、outputPaused true',
    stateFake.requests.length === gatedRequestsBefore &&
      gatedView?.state === "idle" &&
      gatedView.queued === 2 &&
      gatedView.outputPaused === true,
    "no request, idle with queued 2 and outputPaused true",
    JSON.stringify({
      requests: stateFake.requests.length - gatedRequestsBefore,
      state: gatedView?.state,
      queued: gatedView?.queued,
      outputPaused: gatedView?.outputPaused,
    }),
  );

  // 闸关着的时候新挂一条订阅：快照仍是 idle（闸不改状态）
  const gatedStream = subscribeUpdates(clientK, sessionK.id);
  await gatedStream.until(
    () => gatedStream.updates.length > 0,
    "the snapshot frame with the output gate closed",
  );
  check(
    "17.3 闸关着时新挂的订阅：第一片仍是 state_update idle，不是 running",
    gatedStream.updates[0]?.sessionUpdate === "state_update" &&
      gatedStream.updates[0].state === "idle",
    'a first state_update with state "idle"',
    JSON.stringify(gatedStream.updates[0]),
  );

  // 继续：开输出闸，压着的两句按原顺序接着跑
  const openedGate = await clientK["session.continue"].mutate({ sessionId: sessionK.id });
  check(
    "17.4 session.continue 开闸：交回的那一行 outputPaused 变回 false，队列里那两句还在（queued 2）",
    openedGate.outputPaused === false && openedGate.queued === 2 && openedGate.state !== "idle",
    "outputPaused false with queued 2",
    JSON.stringify({
      outputPaused: resumed.outputPaused,
      queued: resumed.queued,
      state: resumed.state,
    }),
  );

  const resumedFrom = gatedStream.updates.length;
  await gatedStream.until(
    () => turnEnd(gatedStream.updates, resumedFrom) !== undefined,
    "the first gated turn to end",
  );
  const gatedFirstEnd = turnEnd(gatedStream.updates, resumedFrom);
  await gatedStream.until(
    () => turnEnd(gatedStream.updates, gatedFirstEnd + 1) !== undefined,
    "the second gated turn to end",
  );
  const gatedRequests = stateFake.requests.slice(gatedRequestsBefore);
  const settledGates = await viewOfK();
  console.log(`gated turns -> ${JSON.stringify(gatedRequests.map(saidIn))}`);
  check(
    '17.5 开闸之后两句按原顺序跑完：两轮请求里的话是「闸后第一句」在前，跑完是 state "idle"、queued 0',
    gatedRequests.length === 2 &&
      JSON.stringify(saidIn(gatedRequests[0]).slice(-1)) === JSON.stringify(["闸后第一句"]) &&
      JSON.stringify(saidIn(gatedRequests[1]).slice(-2)) ===
        JSON.stringify(["闸后第一句", "闸后第二句"]) &&
      settledGates?.state === "idle" &&
      settledGates.queued === 0,
    "the first sentence then the second, then idle with queued 0",
    JSON.stringify({
      requests: gatedRequests.map(saidIn),
      state: settledGates?.state,
      queued: settledGates?.queued,
    }),
  );

  // 中断 = 掐在途 + 关输出闸（账 2.4）
  const cancelHistoryBefore = (await clientK["session.history"].query({ sessionId: sessionK.id }))
    .messages;
  const gateRepliesBefore = cancelHistoryBefore.filter(
    (entry) => entry.role === "assistant" && textOf(entry).length > 0,
  ).length;
  stateFake.hold(true);
  const beforeCancelRequests = stateFake.requests.length;
  await clientK["session.push"].mutate({ sessionId: sessionK.id, text: "要掐掉的那一句" });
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

  // 输入闸：关上之后投递被拒，队列一个字节不动
  const beforeInputView = await viewOfK();
  const closedInput = await clientK["session.gates"].mutate({
    sessionId: sessionK.id,
    inputPaused: true,
  });
  const rejected = await failureOf(() =>
    clientK["session.push"].mutate({ sessionId: sessionK.id, text: "闸关着时投的话" }),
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

  // 18 通知：写进去、落库、按会话清，会话级的那一条从订阅上出去
  await rm(NOTICE_ROOT, { recursive: true, force: true });
  await mkdir(NOTICE_PROJECT_DIR, { recursive: true });
  noticeFake = await startFakeLlm({ port: 0, reply: { content: "好" } });
  await writeNoticeRoot(noticeFake.url);

  // 写入：通知的写入方是宿主自己，线上没有哪条过程替客户端写一条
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
  const wsClientM = createWSClient({ url: urlM });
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

  // 同一份数据根起第二台宿主：它落库了，不是留在上一台进程的内存里
  await stopHost(hostM);
  hostN = startHost(noticeFake.url, NOTICE_ROOT);
  const urlN = await hostN.url;
  console.log(`host N ${urlN} (data root ${NOTICE_ROOT})`);
  const wsClientN = createWSClient({ url: urlN });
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

  // 会话级的那一条上流：载荷与 notice.list 读到的逐字相同；全局的不上流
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

  // 删会话：挂在它名下的那几条通知跟着没，全局的那几条一条不少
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

  // 19 硬线防护：guard 线之上的那一次请求根本不发出去；改完线之后同一段会话照常跑
  await rm(GUARD_ROOT, { recursive: true, force: true });
  await mkdir(GUARD_PROJECT_DIR, { recursive: true });
  guardFake = await startFakeLlm({ port: 0, reply: { content: "好" } });
  await writeGuardRoot(guardFake.url, GUARD_LINE);

  hostO = startHost(guardFake.url, GUARD_ROOT);
  const urlO = await hostO.url;
  console.log(`host O ${urlO} (data root ${GUARD_ROOT})`);
  const wsClientO = createWSClient({ url: urlO });
  stops.push(() => wsClientO.close());
  const clientO = createTRPCClient({ links: [wsLink({ client: wsClientO })] });
  const projectO = await clientO["workspace.ensure"].mutate({ cwd: GUARD_PROJECT_DIR });
  const bornO = await clientO["session.create"].mutate({
    workspaceId: projectO.workspace.id,
    agentId: GUARD_AGENT_ID,
  });
  const sessionO = bornO.session.id;
  // 先自己起个名字：自动起名会另发一次请求，把「哪一次是这一轮」搅乱
  await clientO["session.rename"].mutate({ sessionId: sessionO, name: "第十九段的那一段" });
  await clientO["session.wake"].mutate({ sessionId: sessionO });
  const guardStream = subscribeUpdates(clientO, sessionO);
  await guardStream.until(
    () => guardStream.updates.length > 0,
    "the snapshot frame of the guarded session",
  );

  // 第一轮照常跑完：这一轮之后历史里有一条带着用量 21 的回答，硬线才有得判
  await clientO["session.push"].mutate({ sessionId: sessionO, text: "第一句" });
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
  await clientO["session.push"].mutate({ sessionId: sessionO, text: "第二句" });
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

  // 改大那条线：定义文件改完重启，同一段会话再唤醒（判定那一头每次现读，不存快照）
  await stopHost(hostO);
  await writeGuardRoot(guardFake.url, GUARD_LINE_RAISED);
  hostP = startHost(guardFake.url, GUARD_ROOT);
  const urlP = await hostP.url;
  console.log(`host P ${urlP} (data root ${GUARD_ROOT})`);
  const wsClientP = createWSClient({ url: urlP });
  stops.push(() => wsClientP.close());
  const clientP = createTRPCClient({ links: [wsLink({ client: wsClientP })] });
  await clientP["session.wake"].mutate({ sessionId: sessionO });
  const raisedStream = subscribeUpdates(clientP, sessionO);
  await raisedStream.until(
    () => raisedStream.updates.length > 0,
    "the snapshot frame after the line was raised",
  );

  const requestsAfterRaised = guardFake.requests.length;
  await clientP["session.push"].mutate({ sessionId: sessionO, text: "第三句" });
  await raisedStream.until(
    () => turnEnd(raisedStream.updates, 0) >= 0,
    "the turn after the line was raised",
  );
  const raisedHistory = (await clientP["session.history"].query({ sessionId: sessionO })).messages;
  console.log(
    `guard raised -> ${JSON.stringify({ requests: guardFake.requests.length, last: textOf(raisedHistory.at(-1)) })}`,
  );
  check(
    "19.3 把线调到 1_000_000（用量 21 在线下）之后同一段会话照常跑完：假端点从 1 次变 2 次，回话进了历史",
    guardFake.requests.length === requestsAfterRaised + 1 &&
      raisedHistory.at(-1)?.role === "assistant" &&
      textOf(raisedHistory.at(-1)) === "好",
    "one more request and the reply in the history",
    JSON.stringify({
      requests: guardFake.requests.length,
      last: textOf(raisedHistory.at(-1)),
    }),
  );

  // 20 队列里的一条投递：急缓两档、排队区看得见、清得掉
  await rm(INBOX_ROOT, { recursive: true, force: true });
  await mkdir(INBOX_PROJECT_DIR, { recursive: true });
  inboxFake = await startFakeLlm({ port: 0, reply: { content: "好" } });
  await writeInboxRoot(inboxFake.url);

  hostQ = startHost(inboxFake.url, INBOX_ROOT);
  const urlQ = await hostQ.url;
  console.log(`host Q ${urlQ} (data root ${INBOX_ROOT})`);
  const wsClientQ = createWSClient({ url: urlQ });
  stops.push(() => wsClientQ.close());
  const clientQ = createTRPCClient({ links: [wsLink({ client: wsClientQ })] });
  const projectQ = await clientQ["workspace.ensure"].mutate({ cwd: INBOX_PROJECT_DIR });
  const bornQ = await clientQ["session.create"].mutate({ workspaceId: projectQ.workspace.id });
  const sessionQ = bornQ.session.id;
  // 先自己起个名字：自动起名会另发一次请求，把「哪一次是这一轮」搅乱
  await clientQ["session.rename"].mutate({ sessionId: sessionQ, name: "第二十段的那一段" });
  await clientQ["session.wake"].mutate({ sessionId: sessionQ });
  const inboxStream = subscribeUpdates(clientQ, sessionQ);
  await inboxStream.until(
    () => inboxStream.updates.length > 0,
    "the snapshot frame of the inbox session",
  );

  // 让一轮卡在端点上：这一轮已经取走了它那句，后面投的两句都排在队列里
  inboxFake.hold(true);
  const heldBefore = inboxFake.requests.length;
  await clientQ["session.push"].mutate({ sessionId: sessionQ, text: "卡住的那一句" });
  await waitFor(
    "the held turn to reach the endpoint",
    () => inboxFake.requests.length > heldBefore || undefined,
  );
  await clientQ["session.push"].mutate({
    sessionId: sessionQ,
    text: "别人寄来的话",
    priority: "high",
    source: "session",
  });
  await clientQ["session.push"].mutate({
    sessionId: sessionQ,
    text: "后台回来的结果",
    priority: "low",
    source: "background",
  });

  const queuedView = await clientQ["session.inbox"].query({ sessionId: sessionQ });
  console.log(`session.inbox (a turn is held) -> ${JSON.stringify(queuedView.entries)}`);
  check(
    "20.1 一轮卡着时投两句：session.inbox 列出两条，priority 分别是 high 与 low，都带着自己的来源标签",
    queuedView.entries.length === 2 &&
      queuedView.entries[0].priority === "high" &&
      queuedView.entries[0].source === "session" &&
      queuedView.entries[1].priority === "low" &&
      queuedView.entries[1].source === "background" &&
      queuedView.entries.every((entry) => typeof entry.createdAt === "number"),
    "two entries with high/session then low/background",
    JSON.stringify(queuedView.entries),
  );

  // 放流：急档那一句先被取走，缓档那一句等在它后面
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
  const secondSaid = saidOrders[1] ?? [];
  check(
    "20.2 放流之后按队列次序跑：急档那句在第二次请求体里、缓档那句在第三次里（缓档排在急档后面，不插队）",
    saidOrders.length === 3 &&
      firstSaid.length === 1 &&
      secondSaid.some((text) => text.includes("别人寄来的话")) &&
      !secondSaid.some((text) => text.includes("后台回来的结果")) &&
      (saidOrders[2] ?? []).some((text) => text.includes("后台回来的结果")),
    "the urgent sentence in the second request and the slow one in the third",
    JSON.stringify(saidOrders),
  );

  // 清排队区：先把输出闸关上，投两句都排着，再清
  await clientQ["session.gates"].mutate({ sessionId: sessionQ, outputPaused: true });
  await clientQ["session.push"].mutate({ sessionId: sessionQ, text: "排着的甲" });
  await clientQ["session.push"].mutate({ sessionId: sessionQ, text: "排着的乙" });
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

  // 重启：库里那几行带着档位回来；没有活物时也真清得掉（账 2.12）
  await clientQ["session.gates"].mutate({ sessionId: sessionQ, outputPaused: true });
  await clientQ["session.push"].mutate({
    sessionId: sessionQ,
    text: "重启前投的急档",
    priority: "high",
    source: "session",
  });
  await clientQ["session.push"].mutate({
    sessionId: sessionQ,
    text: "重启前投的缓档",
    priority: "low",
    source: "background",
  });
  await stopHost(hostQ);

  hostR = startHost(inboxFake.url, INBOX_ROOT);
  const urlR = await hostR.url;
  console.log(`host R ${urlR} (data root ${INBOX_ROOT})`);
  const wsClientR = createWSClient({ url: urlR });
  stops.push(() => wsClientR.close());
  const clientR = createTRPCClient({ links: [wsLink({ client: wsClientR })] });

  const restored = await clientR["session.inbox"].query({ sessionId: sessionQ });
  console.log(
    `session.inbox (after a restart, no live session) -> ${JSON.stringify(restored.entries)}`,
  );
  check(
    "20.4 重启之后排队区还在，档位与来源跟着那一行回来：high/session 在前、low/background 在后，不是一律变回急档",
    restored.entries.length === 2 &&
      restored.entries[0].priority === "high" &&
      restored.entries[0].source === "session" &&
      restored.entries[1].priority === "low" &&
      restored.entries[1].source === "background",
    "high/session then low/background after a restart",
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

  // 21 会话控制那三处：思考档位、换模型清档位、关闭前那两个数
  await rm(LEVELS_ROOT, { recursive: true, force: true });
  await mkdir(LEVELS_PROJECT_DIR, { recursive: true });
  levelsFake = await startFakeLlm({ port: 0, reply: { content: "好" } });
  await writeLevelsRoot(levelsFake.url);

  hostS = startHost(levelsFake.url, LEVELS_ROOT);
  const urlS = await hostS.url;
  console.log(`host S ${urlS} (data root ${LEVELS_ROOT})`);
  const wsClientS = createWSClient({ url: urlS });
  stops.push(() => wsClientS.close());
  const clientS = createTRPCClient({ links: [wsLink({ client: wsClientS })] });
  const projectS = await clientS["workspace.ensure"].mutate({ cwd: LEVELS_PROJECT_DIR });
  const bornV = await clientS["session.create"].mutate({ workspaceId: projectS.workspace.id });
  const sessionV = bornV.session.id;
  await clientS["session.rename"].mutate({ sessionId: sessionV, name: "第二十一段的那一段" });
  await clientS["session.wake"].mutate({ sessionId: sessionV });
  /** 这一段在列表上的那一行：关闭前那两个数就从这一格里读 */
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
      (refusedPlain.data?.hostMessage ?? refusedPlain.message).includes(
        "declares no thinking levels",
      ) &&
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

  // 关闭前那两个数：这一段在跑没有、排队几条
  levelsFake.hold(true);
  const heldBeforeS = levelsFake.requests.length;
  await clientS["session.push"].mutate({ sessionId: sessionV, text: "要关掉时正在跑的那一句" });
  await waitFor(
    "the turn to be held at the endpoint",
    () => levelsFake.requests.length > heldBeforeS || undefined,
  );
  await clientS["session.push"].mutate({ sessionId: sessionV, text: "排着的第一句" });
  await clientS["session.push"].mutate({ sessionId: sessionV, text: "排着的第二句" });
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
  await stopHost(hostP);
  await stopHost(hostQ);
  await stopHost(hostR);
  await stopHost(hostS);
  if (titleFake !== undefined) await titleFake.close();
  if (assetFake !== undefined) await assetFake.close();
  if (stateFake !== undefined) await stateFake.close();
  if (noticeFake !== undefined) await noticeFake.close();
  if (guardFake !== undefined) await guardFake.close();
  if (inboxFake !== undefined) await inboxFake.close();
  if (levelsFake !== undefined) await levelsFake.close();
  if (fake !== undefined) await fake.close();
}

if (failures.length > 0) {
  console.log(`failed: ${failures.join(" | ")}`);
  process.exitCode = 1;
} else {
  console.log("all twenty-one checks passed");
}
