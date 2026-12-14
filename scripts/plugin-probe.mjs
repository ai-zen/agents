/**
 * 探针尺子：插件机制本身（`TRD.md` §4.2 / §6.1 / §9 / §12）。
 *
 * 与另外三套尺子不同的地方：它们量的是**跟产品有关的行为**（工具语义、纵切流程、ACP），这一套量的是
 * **「装与不装」这件事**——
 *
 * 1. 一颗根出厂时一个插件都没有（`App` 不自己装，§12）；
 * 2. 没装交接模块的根上，会话行**没有**那三格扩展（§4.2「不装哪个模块，它那几格就不存在」）；
 * 3. 没装的模块，它那组过程也不在线上（§9）；
 * 4. 装上之后，模块服务、行扩展、过程表、实现表四处一起出现 —— 四处是一颗插件的一次安装，不是四件事；
 * 5. 认领重键在装配期抛（两格认领同一格，抬上来的那一格归属就不确定）；
 * 6. 一行上有几个模块就折几组格，谁也不覆盖谁；
 * 7. **没装的模块，刷新那条路上也不出声**：裸根上 `workspace.reload` 照样成立，回执只有核心
 *    自己那两份的账（`TRD.md` §9 末句：核心不认识任何模块名，所以它不按名字去问谁）。
 *
 * 它跑的是一个**裸根**（只有库、字节、配置），不起 WS、不连端点：这一套要判的是装配期的事。
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  App,
  factoryDocuments,
  MemoryBlobs,
  MemoryStore,
  coreProcedures,
  handoff,
  reloadWorkspace,
  sessionWireRowOf,
} from "../packages/sdk/dist/index.js";
import {
  borrowedSchema,
  mergeProcedures,
  procedure,
} from "../packages/sdk/dist/link/Procedures.js";

let failures = 0;
let total = 0;

function ok(name, condition, detail) {
  total += 1;
  if (condition) {
    console.log(`ok   ${String(total).padStart(2)} ${name}`);
    return;
  }
  failures += 1;
  console.log(
    `not ok ${String(total).padStart(2)} ${name}${detail === undefined ? "" : `\n     ${detail}`}`,
  );
}

/** 一行会话：直接把库里的形状写出来（这一套不造会话，只折这一行） */
function rowOf(ext = {}) {
  return {
    id: "s-probe",
    workspaceId: "w-probe",
    name: "新会话",
    nameSource: "default",
    pinned: false,
    agentId: "a-probe",
    modelId: null,
    thinkingLevel: null,
    lineage: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ext,
  };
}

const root = await mkdtemp(join(tmpdir(), "agents-plugin-probe-"));

function bareApp() {
  return new App({
    // 出厂清单是装配方交进来的（TRD.md §12）：这一份默认实现由 SDK 包根导出
    seed: factoryDocuments(),
    store: new MemoryStore(),
    blobs: new MemoryBlobs(),
    config: { read: async () => ({}), write: async () => {} },
    paths: {
      dataRoot: root,
      databaseFile: join(root, "ai-zen.v2.db"),
      blobDir: join(root, "assets"),
      configFile: join(root, "config.json"),
      agentsDir: join(root, "agents"),
      subAgentsDir: join(root, "sub-agents"),
      homeDir: root,
    },
  });
}

try {
  // ① 裸根：一个插件都没有
  const bare = bareApp();
  ok(
    "① 出厂这一颗根一个插件都没装（清单是宿主的产品决定）",
    bare.installed().length === 0 && bare.modules.names().length === 0,
    `installed=${JSON.stringify(bare.installed())} modules=${JSON.stringify(bare.modules.names())}`,
  );

  // ② 没装交接：会话行上没有那三格
  const bareRow = sessionWireRowOf(bare.rows.claims("session"), rowOf());
  ok(
    "② 没装交接模块的根上，会话行没有 autoHandoff / handoffThreshold / guardThreshold 三格",
    !("autoHandoff" in bareRow) &&
      !("handoffThreshold" in bareRow) &&
      !("guardThreshold" in bareRow),
    `折出来的行是 ${JSON.stringify(Object.keys(bareRow))}`,
  );
  ok("② 之二 根上也没有 app.handoff 这个模块服务", bare.has("handoff") === false);

  // ③ 装上交接：服务、认领、抬格三样一起出现
  const app = bareApp();
  app.install(handoff);
  const wired = sessionWireRowOf(app.rows.claims("session"), rowOf());
  ok(
    "③ 装上 handoff 之后：模块名报得出来、服务挂得上",
    app.modules.names().join(",") === "handoff" && app.has("handoff") === true,
    `modules=${JSON.stringify(app.modules.names())} has=${app.has("handoff")}`,
  );
  ok(
    "③ 之二 会话行上那三格立刻出现，取值是出厂那一份（false / null / null）",
    wired.autoHandoff === false && wired.handoffThreshold === null && wired.guardThreshold === null,
    JSON.stringify({ a: wired.autoHandoff, h: wired.handoffThreshold, g: wired.guardThreshold }),
  );
  ok(
    "③ 之三 库里那一份一个字没动（抬格只换交出去的那一份）",
    JSON.stringify(rowOf().ext) === "{}",
    JSON.stringify(rowOf().ext),
  );

  // ④ 不装的模块，它那组过程不在线上：拿下面那颗探针模块当判据（装配前后各看一次）
  const beforeInstall = mergeProcedures(coreProcedures, app.routes.list());
  // 模块那几条过程必须不在核心表里（`TRD.md` §10）。名单照 §9 的模块表抄，加一条就在这里加一条：
  // `session.updateAutoHandoff` 还在搬（它归交接模块，第 8 条过程），搬完把名字加进来
  const moduleProcedures = [
    "handoff.start",
    "handoff.cancel",
    "handoff.status",
    "session.updateAutoHandoff",
    "session.updateThresholds",
    "config.mcp.list",
    "config.mcp.update",
    "config.mcp.delete",
    "host.upgrade",
  ];
  const leaked = moduleProcedures.filter((name) => Object.hasOwn(coreProcedures, name));
  ok(
    "④ 之一 模块那几条过程不在核心表里（`TRD.md` §10：它们归模块表）",
    leaked.length === 0,
    `还在核心表里：${leaked.join(",")}`,
  );
  ok(
    "④ 没装的模块，它那组过程不在合并表里",
    !("probe.echo" in beforeInstall),
    Object.keys(beforeInstall)
      .filter((n) => n.startsWith("probe."))
      .join(","),
  );

  // ⑤ 一颗插件登记一组过程：表与实现同一处，路由器要核得出实现
  const probeTable = {
    // 这一格判的不是 schema 内容，是「表与实现能不能一起登记」，所以入参出参用最松的那一份
    "probe.echo": procedure({
      kind: "query",
      input: borrowedSchema(),
      output: borrowedSchema(),
    }),
  };
  const probePlugin = {
    id: "probe",
    install(target) {
      target.routes.register(probeTable, { "probe.echo": ({ text }) => ({ echoed: text }) });
      target.rows.claim("session", {
        key: "probe",
        fold: () => ({ probeCell: "probe-value" }),
      });
    },
  };
  app.install(probePlugin);
  const merged = mergeProcedures(coreProcedures, app.routes.list());
  const handlers = app.routes.handlers();
  ok(
    "⑤ 插件登记的过程进了合并表，实现也一起进来了（不用装配方记得再并一次）",
    "probe.echo" in merged && typeof handlers["probe.echo"] === "function",
    `merged=${"probe.echo" in merged} handler=${typeof handlers["probe.echo"]}`,
  );

  ok(
    "⑤ 之二 同一颗插件登记的两样一起生效：过程进了合并表、那一格也进了抬格",
    "probe.echo" in merged &&
      sessionWireRowOf(app.rows.claims("session"), rowOf()).probeCell === "probe-value",
    `merged=${"probe.echo" in merged}`,
  );

  // ⑥ 一行上有几个模块就折几组格
  const twoCells = sessionWireRowOf(app.rows.claims("session"), rowOf());
  ok(
    "⑥ 两个模块认领的格同时抬上来，谁也不覆盖谁",
    twoCells.autoHandoff === false && twoCells.probeCell === "probe-value",
    JSON.stringify({ autoHandoff: twoCells.autoHandoff, probeCell: twoCells.probeCell }),
  );

  // ⑦ 重键在装配期抛
  let duplicate;
  try {
    app.install({
      id: "probe-again",
      install(target) {
        target.rows.claim("session", { key: "probe", fold: () => ({ probeCell: "second" }) });
      },
    });
  } catch (cause) {
    duplicate = cause instanceof Error ? cause.message : String(cause);
  }
  ok(
    "⑦ 两个模块认领同一个键：装配期就抛，句子说清一格只有一个认领方",
    typeof duplicate === "string" && duplicate.includes("一格只有一个认领方"),
    duplicate,
  );

  // ⑧ 没装任何模块的根上，刷新那条路也照常成立：核心不按名字去问谁，所以「没装」不是一边搭出来的根
  // 才有的形状。这一条与 ① 是同一个裸根（一个插件都没有），不另造台面
  const bareWorkspace = bare.workspaces.ensure(root);
  const receipt = await reloadWorkspace(bare, bareWorkspace.id);
  const expectedKeys = [
    "available",
    "before",
    "changed",
    "changes",
    "contents",
    "cwd",
    "errors",
    "live",
    "reread",
    "sources",
    "workspaceId",
  ];
  ok(
    "⑧ 裸根上刷新照常成立：回执就那几格（没有一格是某个模块的）",
    JSON.stringify(Object.keys(receipt).sort()) === JSON.stringify(expectedKeys.sort()),
    JSON.stringify(Object.keys(receipt)),
  );
  ok(
    "⑧ 之二 没有活物、没有来源那两份是空账，不是报错",
    receipt.live === false &&
      receipt.sources.length === 0 &&
      receipt.reread.config === true &&
      receipt.reread.definitions === true &&
      receipt.errors.length === 0,
    JSON.stringify({ live: receipt.live, sources: receipt.sources, errors: receipt.errors }),
  );
  ok(
    "⑧ 之三 四个维的读数都在（维名是核心自己的字表，与装上什么无关）",
    ["tools", "skills", "subagents", "mcps"].every(
      (dimension) => typeof receipt.available[dimension] === "number",
    ),
    JSON.stringify(receipt.available),
  );
} finally {
  await rm(root, { recursive: true, force: true });
}

console.log(
  failures === 0 ? `all ${total} checks passed` : `${failures} of ${total} checks failed`,
);
process.exitCode = failures === 0 ? 0 : 1;
