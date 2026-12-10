/**
 * 纵切自验：连上真宿主，走一遍项目域的四件事。
 *
 * 连的地址与临时目录从环境变量读：VSLICE_URL（缺省 ws://127.0.0.1:8790）、
 * VSLICE_ROOT（缺省 /tmp/vslice-root）。四项都对，退出码 0；任何一项不对，退出码 1 并说清是哪一项。
 */
import { mkdir } from "node:fs/promises";
import { basename, resolve } from "node:path";

import { createTRPCClient, createWSClient, wsLink } from "@trpc/client";

const url = process.env.VSLICE_URL ?? "ws://127.0.0.1:8790";
const root = process.env.VSLICE_ROOT ?? "/tmp/vslice-root";

const failures = [];

/** 一条断言：过了打 ok，没过记下来并说清实到的值 */
function check(name, ok, detail) {
  if (ok) {
    console.log(`ok   ${name}`);
    return;
  }
  failures.push(name);
  console.log(`FAIL ${name}: ${detail}`);
}

const dirA = resolve(root, "proj-a");
const dirB = resolve(root, "proj-b");
await mkdir(dirA, { recursive: true });
await mkdir(dirB, { recursive: true });

const wsClient = createWSClient({ url });
const client = createTRPCClient({ links: [wsLink({ client: wsClient })] });

/** 名字用过程表上的原名：带点的那一整串就是一个键 */
const ensure = (input) => client["workspace.ensure"].mutate(input);
const list = () => client["workspace.list"].query();

try {
  console.log(`url ${url}`);
  console.log(`cwd a ${dirA}`);
  console.log(`cwd b ${dirB}`);

  const first = await ensure({ cwd: dirA });
  console.log(`ensure(a) -> ${JSON.stringify(first.workspace)}`);
  check(
    "1 ensure 建出一行：cwd 归一成绝对路径，name 缺省取目录名",
    first.workspace.cwd === dirA && first.workspace.name === basename(dirA),
    `want cwd ${dirA} and name ${basename(dirA)}`,
  );

  const afterFirst = await list();
  console.log(`list() -> ${JSON.stringify(afterFirst)}`);
  check(
    "2 list 交回这一行",
    afterFirst.length === 1 && afterFirst[0].id === first.workspace.id,
    `want one row with id ${first.workspace.id}`,
  );

  const again = await ensure({ cwd: dirA });
  console.log(`ensure(a) again -> ${JSON.stringify(again.workspace)}`);
  check(
    "3 同一个 cwd 再 ensure 一次，交回的仍是同一个 id",
    again.workspace.id === first.workspace.id,
    `want id ${first.workspace.id}`,
  );

  // 两行落在同一毫秒时，次序由 id 定，与建行先后无关，第四项会假红；先隔开两行的时间
  await new Promise((wake) => setTimeout(wake, 5));

  const other = await ensure({ cwd: dirB });
  console.log(`ensure(b) -> ${JSON.stringify(other.workspace)}`);
  const afterSecond = await list();
  console.log(`list() -> ${JSON.stringify(afterSecond)}`);
  check(
    "4 另一个 cwd 建出第二行，list 两行且后建的在前",
    other.workspace.id !== first.workspace.id &&
      afterSecond.length === 2 &&
      afterSecond[0].id === other.workspace.id &&
      afterSecond[1].id === first.workspace.id,
    `want two rows, first ${other.workspace.id}, then ${first.workspace.id}`,
  );
} catch (cause) {
  failures.push("calls did not go through");
  console.log(
    `FAIL calls did not go through: ${cause instanceof Error ? cause.message : String(cause)}`,
  );
} finally {
  wsClient.close();
}

if (failures.length > 0) {
  console.log(`failed: ${failures.join(" | ")}`);
  process.exitCode = 1;
} else {
  console.log("all four checks passed");
}
