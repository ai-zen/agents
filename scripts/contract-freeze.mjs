/**
 * 契约冻结的尺子（`TRD.md` §10）：核心表与 SDK 根上转出的四张模块表，逐条与
 * `packages/sdk/test/contract-freeze.json` 比 —— 少名字、改形状、多名字，三样都红。
 *
 * 指纹的算法只有一份（`packages/sdk/src/link/contractFreeze.ts`），两块尺子共用：这一条读 `dist`
 * （`pnpm -r build` 之后跑，与 `core-tools.mjs` / `plugin-probe.mjs` 同一条路），`pnpm test` 里那一条
 * （`packages/sdk/src/link/contractFreeze.test.ts`）读 `src`，改完形状不必先构建就红。
 *
 * 用法：
 *   node scripts/contract-freeze.mjs            判据。红则退出码 1。
 *   node scripts/contract-freeze.mjs --write    把这一次「只加了名字」的结果落进快照。
 *
 * 写快照只在人显式跑这一条时发生，用例里一个字节都不写。改形状要落进快照，得先把快照里那一条删掉
 * （那一次删除在 `git diff` 里看得见），再跑一次 `--write`：冻结不该是一台给什么都盖章的机器。
 */
import { readFile, writeFile } from "node:fs/promises";

const SNAPSHOT = new URL("../packages/sdk/test/contract-freeze.json", import.meta.url);
const RULER = new URL("../packages/sdk/dist/link/contractFreeze.js", import.meta.url);

let ruler;
try {
  ruler = await import(RULER.href);
} catch (cause) {
  console.error(`Cannot read the built ruler at ${RULER.pathname}: run \`pnpm -r build\` first`);
  console.error(String(cause?.message ?? cause));
  process.exit(1);
}

const { additionsOnly, contractDiff, fingerprintsOf, frozenTables } = ruler;

const write = process.argv.includes("--write");
const live = fingerprintsOf(frozenTables());

/** 快照里那一份。不在就交回 `undefined` —— 「没有快照」与「快照是空的」是两件事 */
async function readSnapshot() {
  let text;
  try {
    text = await readFile(SNAPSHOT, "utf8");
  } catch {
    return undefined;
  }
  const parsed = JSON.parse(text);
  if (typeof parsed?.tables !== "object" || parsed.tables === null) {
    console.error(
      `Snapshot at ${SNAPSHOT.pathname} has no "tables": it is not a contract snapshot`,
    );
    process.exit(1);
  }
  return parsed.tables;
}

/** 一处变化写成几行：名字、动词，以及入参与出参各自的「之前 → 之后」 */
function linesOf(change) {
  const head = `${change.what.padEnd(7)} ${change.table}/${change.name}`;
  if (change.what === "added") {
    return [
      head,
      `        入参  ${change.after.input}`,
      `        出参  ${change.after.output}`,
      `        动词  ${change.after.kind}`,
    ];
  }
  if (change.what === "removed") {
    return [head, `        快照里有、此刻的表上没有这一条`];
  }
  const lines = [head];
  if (change.before.kind !== change.after.kind) {
    lines.push(`        动词  ${change.before.kind} → ${change.after.kind}`);
  }
  if (change.before.input !== change.after.input) {
    lines.push(`        入参  ${change.before.input}`);
    lines.push(`          →   ${change.after.input}`);
  }
  if (change.before.output !== change.after.output) {
    lines.push(`        出参  ${change.before.output}`);
    lines.push(`          →   ${change.after.output}`);
  }
  return lines;
}

/** 快照里那条路只有一条：`--write` 之外不落笔。`note` 写在最前面，快照因此自己说得出怎么来的 */
const NOTE =
  "契约快照（TRD.md §10）：由 `node scripts/contract-freeze.mjs --write` 生成，手改请走那条命令";

const snapshot = await readSnapshot();
const countOf = (tables) =>
  Object.entries(tables)
    .map(([table, names]) => `${table} ${Object.keys(names).length}`)
    .join(" / ");

if (snapshot === undefined) {
  if (!write) {
    console.log(`not ok 契约快照：${SNAPSHOT.pathname} 不在`);
    console.log(`       跑 node scripts/contract-freeze.mjs --write 把今天这五张表记下来`);
    process.exit(1);
  }
  const tables = live;
  await writeFile(SNAPSHOT, `${JSON.stringify({ note: NOTE, tables }, null, 2)}\n`, "utf8");
  console.log(`ok   契约快照不在：这一次把五张表整份写下来了（${countOf(tables)}）`);
  process.exit(0);
}

const changes = contractDiff(snapshot, live);

if (write) {
  if (!additionsOnly(changes)) {
    console.log(`not ok 拒绝写快照：这一次的变化不止「加了名字」（${changes.length} 处）`);
    for (const change of changes)
      console.log(
        linesOf(change)
          .map((line) => `       ${line}`)
          .join("\n"),
      );
    console.log(
      "       改形状的那几条要落进快照：先把快照里那几条删掉（那一次删除 git 里看得见），再跑一次 --write",
    );
    process.exit(1);
  }
  if (changes.length === 0) {
    console.log(`ok   契约快照没有变化，一个字节都没写（${countOf(live)}）`);
    process.exit(0);
  }
  const tables = live;
  await writeFile(SNAPSHOT, `${JSON.stringify({ note: NOTE, tables }, null, 2)}\n`, "utf8");
  console.log(`ok   契约快照写下来了：多了 ${changes.length} 个名字（${countOf(tables)}）`);
  for (const change of changes)
    console.log(
      linesOf(change)
        .map((line) => `       ${line}`)
        .join("\n"),
    );
  process.exit(0);
}

if (changes.length === 0) {
  console.log(`ok   契约快照：五张表逐条相同（${countOf(live)}）`);
  process.exit(0);
}

const judgments = {
  removed: "少了名字（不许）",
  shape: "改了已有名字的形状（不许）",
  added: "多了名字（只有人显式跑 --write 才算数，别静默）",
};
for (const what of ["removed", "shape", "added"]) {
  const group = changes.filter((change) => change.what === what);
  if (group.length === 0) continue;
  console.log(`not ok ${judgments[what]}：${group.length} 处`);
  for (const change of group)
    console.log(
      linesOf(change)
        .map((line) => `       ${line}`)
        .join("\n"),
    );
}
if (changes.some((change) => change.what === "added") && additionsOnly(changes)) {
  console.log("       这一次只有「多了名字」：确认之后跑 node scripts/contract-freeze.mjs --write");
}
process.exit(1);
