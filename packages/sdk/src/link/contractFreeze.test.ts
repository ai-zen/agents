/**
 * 契约冻结那条判据的用例（`TRD.md` §10：「只许往表上加名字，不许改已有名字的入参与出参形状」）。
 *
 * 两条：今天这五张表与快照逐条相同；以及尺子本身会红 —— 拿内存里的表改一格必填、少一个名字、多一个
 * 名字，三种都变红，而只有「多了名字」那一种能被 `--write` 收下。第二条要证明的是第一条不是一条恒绿的
 * 断言：一块量不出变化的尺子与没有尺子是一回事。
 *
 * 快照是 `test/contract-freeze.json`，生成那条命令是 `node scripts/contract-freeze.mjs --write`；
 * 用例只读不写 —— 形状变了就红，要不要落进快照是人显式跑那一条命令的事。
 */
import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  additionsOnly,
  contractDiff,
  fingerprintsOf,
  frozenTables,
  type ContractTables,
} from "./contractFreeze.js";
import { procedure, type ProcedureTable } from "./Procedures.js";

/** 冻结的那一份：`scripts/contract-freeze.mjs` 写的，位置与它那一份是同一个文件 */
const SNAPSHOT = new URL("../../test/contract-freeze.json", import.meta.url);

/**
 * 内存里的一张表：内存里的过程就这一条，入参两格（一格必填、一格可选），出参一格。
 * 三条自证都从它变出去，好让「改了哪一格」与「红在哪里」是同一件事。
 */
const base: ProcedureTable = {
  "demo.query": procedure({
    kind: "query",
    input: z.object({ question: z.string(), limit: z.number().optional() }),
    output: z.object({ ok: z.boolean() }),
  }),
};

/** 只加一个名字的那一张表：`--write` 唯一会放行的那种变化 */
const grown: ProcedureTable = {
  ...base,
  "demo.extra": procedure({ kind: "mutation", input: z.void(), output: z.void() }),
};

/** 一处变化折成一行，好逐条对上（`shape demo.query` 那一路） */
const linesOf = (changes: readonly { what: string; name: string }[]): string[] =>
  changes.map((change) => `${change.what} ${change.name}`);

describe("契约冻结", () => {
  it("今天这五张表与快照逐条相同", async () => {
    const snapshot = JSON.parse(await readFile(SNAPSHOT, "utf8")) as { tables: ContractTables };
    const live = fingerprintsOf(frozenTables());

    // 快照里那五张表一张都不少：少一张意味着那一张的形状从此没人盯
    expect(Object.keys(snapshot.tables)).toEqual(Object.keys(live));
    expect(contractDiff(snapshot.tables, live)).toEqual([]);
  });

  it("自证：内存里的表多一格必填、把可选改成必填、少一个名字、多一个名字，四样都红", () => {
    const frozen = fingerprintsOf({ demo: base });

    const withRequiredCell = fingerprintsOf({
      demo: {
        "demo.query": procedure({
          kind: "query",
          input: z.object({
            question: z.string(),
            limit: z.number().optional(),
            cursor: z.string(),
          }),
          output: z.object({ ok: z.boolean() }),
        }),
      },
    });
    const narrowed = contractDiff(frozen, withRequiredCell);
    expect(linesOf(narrowed)).toEqual(["shape demo.query"]);
    // 「只加了名字」这一档不收它：改形状要落进快照，得先删掉快照里那一条
    expect(additionsOnly(narrowed)).toBe(false);

    const madeRequired = fingerprintsOf({
      demo: {
        "demo.query": procedure({
          kind: "query",
          input: z.object({ question: z.string(), limit: z.number() }),
          output: z.object({ ok: z.boolean() }),
        }),
      },
    });
    expect(linesOf(contractDiff(frozen, madeRequired))).toEqual(["shape demo.query"]);

    const dropped = contractDiff(frozen, { demo: {} });
    expect(linesOf(dropped)).toEqual(["removed demo.query"]);
    expect(additionsOnly(dropped)).toBe(false);

    const extra = contractDiff(frozen, fingerprintsOf({ demo: grown }));
    expect(linesOf(extra)).toEqual(["added demo.extra"]);
    expect(additionsOnly(extra)).toBe(true);
  });
});
