/**
 * 自验脚本摆现场的那一处：把端点与模型写进一份数据根（`vslice` 与 `acp-smoke` 共用这一份）。
 *
 * 这一代宿主不读 `config.json`（`TRD.md` §18.6）：端点与模型住在库里那三组，偏好那几格住在
 * `settings.json`。摆现场因此往这两处写 —— 与从前写一份 `config.json` 是同一件事：宿主起来之前把
 * 东西摆好，第一句话才解析得出模型。`language: "zh"` 照旧写进去（出厂那一档是 `en`，而这两套尺子的
 * 判据读的是中文成品话）。
 *
 * 为什么两支脚本共用这一份：各写一遍的话，一处改了另一处没改，症状是「一套尺子绿、另一套停在解析
 * 不出模型」，而那看着像宿主的问题。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { SqliteStore } from "../packages/sdk/dist/index.js";
import { pathsFor } from "../packages/sdk/dist/host/paths.js";

/**
 * 一份现场：`endpoint` 一条、`models` 若干条（形状就是库里那三组的一行，`id` ＋ 原样的那几格），
 * `settings` 是要写进 `settings.json` 的偏好那几格（`defaultModel`、`autoTitle`……）。
 */
export function writeCatalog(dataRoot, spec) {
  const paths = pathsFor(dataRoot);
  const store = new SqliteStore(paths.databaseFile);
  try {
    store.endpoints.put(spec.endpoint);
    for (const model of spec.models) store.models.put(model);
  } finally {
    store.close();
  }
  mkdirSync(dirname(paths.settingsFile), { recursive: true });
  writeFileSync(
    paths.settingsFile,
    `${JSON.stringify({ language: "zh", ...spec.settings }, null, 2)}\n`,
    "utf8",
  );
}
