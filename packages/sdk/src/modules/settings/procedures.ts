/**
 * 设置那一域的两条过程（`TRD.md` §18.4）：读一条 `settings.get`，写一条 `settings.set`。
 *
 * 两条都交回**整份**表（登记的五样加每一格现在的值与**它来自哪一层** `layer`）：客户端拿到的是改完
 * 之后的整份设置，不必自己把那一格叠到手里的快照上 —— 叠法一旦漏掉一格，界面就安静地显示旧值。
 *
 * **两层**（项目那一份 `<项目>/.ai-zen/settings.json` → 数据根那一份 `<数据根>/v2/settings.json`，
 * 项目赢、按格合并）：`settings.get` 给一个 `workspaceId` 就是那个项目那一层的合成结果，不给就是
 * 数据根那一层（「这一次没有项目语境」）；`settings.set` 的 `layer` 说写到哪一层 —— 缺省 `user`
 * （数据根那一份，今天那一条路），`workspace` 是项目那一份，那时 `workspaceId` 必给（不给就是
 * `invalid-params`：不知道是哪个项目就不知道改哪一份文件）。写口**只碰目标那一层**。
 *
 * `settings.set` 的 `value` 给 `null` 就是**恢复默认**：那一格从**目标那一层**的文件里删掉，不是往
 * 文件里写一个默认值（`TRD.md` §18.3）。`null` 不会是任何一格的值：登记里只有开关、数、一列里的
 * 一个，三样都不是它。
 *
 * 校验与生效都在宿主这一侧（同一条用户决策）：值合不合登记由设置那一域判（`Settings.write`），不合格
 * 就拒（`invalid-params` / `input-invalid`）；收了的，下一件事就读得到新值 —— 没有「保存」键。
 *
 * 界面照登记表长出来：客户端的每一行都是这份表长出来的（类型 → 控件、取值集合 → 下拉或开关、一句人话
 * → 说明、默认值 → 「恢复默认」），客户端不为某一格手写一行界面。
 */
import { z } from "zod";

import type { App } from "../../app/App.js";
import { asArray, asRecord, textOf } from "../../app/document.js";
import { HostError } from "../../link/hostError.js";
import { listImageModels, listModels } from "../models/catalog.js";
import { procedure, type HandlersOf } from "../../link/Procedures.js";
import type { Settings, SettingsScope } from "./Settings.js";

const settingRowSchema = z.object({
  key: z.string(),
  type: z.enum(["boolean", "number", "string"]),
  values: z.array(z.string()).optional(),
  range: z.object({ min: z.number().optional(), max: z.number().optional() }).optional(),
  choices: z.enum(["agents", "models", "imageModels"]).optional(),
  default: z.unknown(),
  label: z.string(),
  value: z.unknown(),
  layer: z.enum(["workspace", "user", "default"]),
});

/** 出参：整份表（与 `settings.get` 同形） */
const settingsResult = z.object({ settings: z.array(settingRowSchema) });

export const settingsProcedures = {
  /**
   * 读整份。`workspaceId` 给一个项目就是那一层的合成结果（项目有那一格就它、否则数据根那一份、
   * 否则登记里的默认），不给就是数据根那一层。
   *
   * 入参是**可选**的一格对象（不是必给的 `{}`）：这一条原先是 `void`，`cli` 那边照旧一个参数都不传。
   */
  "settings.get": procedure({
    kind: "query",
    input: z.object({ workspaceId: z.string().optional() }).optional(),
    output: settingsResult,
  }),

  /**
   * 写一格，或者删一格（`value` 给 `null`）；`layer` 说写哪一层（缺省数据根那一份）。
   *
   * `value` 必给（`undefined` 不算「恢复默认」）：少给那一格多半是调用方写坏了，而「我以为在删、
   * 其实少传了一个字段」这种事应该是入参不成立，不是一次安静的删除。
   */
  "settings.set": procedure({
    kind: "mutation",
    input: z.object({
      key: z.string(),
      value: z.unknown().refine((one) => one !== undefined, "value is required"),
      layer: z.enum(["user", "workspace"]).optional(),
      workspaceId: z.string().optional(),
    }),
    output: settingsResult,
  }),
} as const;

export function settingsHandlers(app: App): HandlersOf<typeof settingsProcedures> {
  return {
    "settings.get": async (input) => {
      const view = await viewOf(app, input?.workspaceId);
      return { settings: [...view.rows()] };
    },

    "settings.set": async ({ key, value, layer, workspaceId }) => {
      if (layer === "workspace") {
        if (workspaceId === undefined) {
          throw new HostError(
            "invalid-params",
            "input-invalid",
            "写项目那一层的设置要给 `workspaceId`：不知道是哪个项目，就不知道改哪一份 `settings.json`",
            { entity: "setting", settingKey: key, field: "workspaceId" },
          );
        }
        const scope = await app.settings.forWorkspace(workspaceId);
        await writeInto(app, scope, key, value);
        return { settings: [...scope.rows()] };
      }
      // 数据根那一层（缺省）：写口只碰这一份。交回的表按这一次问的那个项目合成（给了 `workspaceId`
      // 时）—— 那一份先取（认不出的项目当场拒），再写：写下去之后才说「这个项目认不出来」是最坏的
      // 一种次序。`view` 不是快照（它每到 `rows()` 那一刻现读），写完之后交回的就是新值
      const view = await viewOf(app, workspaceId);
      await writeInto(app, app.settings, key, value);
      return { settings: [...view.rows()] };
    },
  };
}

/**
 * 这一次交回哪一层的表：给了 `workspaceId` 就是那个项目那一层的合成结果，不给就是数据根那一层。
 *
 * 两者交回的都是 `rows()` 那一副形状（`Settings` 与 `SettingsScope` 共一份 `SettingsView`）。
 */
async function viewOf(app: App, workspaceId: string | undefined): Promise<Settings | SettingsScope> {
  return workspaceId === undefined ? app.settings : await app.settings.forWorkspace(workspaceId);
}

/** 往**目标那一层**写（或者删）一格：`value` 给 `null` 是恢复默认（从那一层删掉那一格） */
async function writeInto(
  app: App,
  target: Settings | SettingsScope,
  key: string,
  value: unknown,
): Promise<void> {
  if (value === null) {
    await target.reset(key);
    return;
  }
  assertReference(app, key, value);
  await target.write(key, value);
}

/**
 * 五格默认项的**引用校验**（`TRD.md` §18.4）：「这一格指的东西在不在」不是这一格的性质，是这一次写入的
 * 处境 —— 所以它不写进登记、也不在 `Settings` 那一域（那里不认识助手定义与模型），落在写口这一层：
 * 按登记校验之后问一句，指不到就拒。
 *
 * 指不到时不写：写进去的话，下一次建会话会在解析模型那一步失败，而界面上看不出原因（旧版那一句
 * `setDefaults` 的注释是同一件事）。清空（`null`）不校验 —— 清空之后没有指向，也就没有指错。
 *
 * 这五格是核心自己的设置，所以判据也在核心自己这一层。模型与图片模型那两份清单从第二期 2a 起是
 * 出厂（代码里）与库里那几条合成的（`models/catalog.ts`），于是这三句问的是那一份 —— 判据与业务码
 * 一字未改。
 */
function assertReference(app: App, key: string, value: unknown): void {
  if (typeof value !== "string") return;

  if (key === "defaultAgent") {
    if (app.definitions.list().some((definition) => definition.id === value)) return;
    throw new HostError(
      "invalid-params",
      "default-agent-missing",
      `这份数据根上没有助手定义「${value}」（agents/${value}.json）`,
      { entity: "agentDefinition", agentDefinitionId: value },
    );
  }

  if (key === "defaultImageModel") {
    if (hasId(listImageModels(app), value)) return;
    throw new HostError(
      "invalid-params",
      "default-image-model-missing",
      `配置里没有 id 为「${value}」的图片模型`,
      { entity: "imageModel", imageModelId: value },
    );
  }

  if (key === "defaultModel" || key === "defaultMigrationModel" || key === "namingModel") {
    if (hasId(listModels(app), value)) return;
    throw new HostError(
      "invalid-params",
      "default-model-missing",
      `配置里没有 id 为「${value}」的模型`,
      { entity: "model", modelId: value },
    );
  }
}

/** 那一格里有没有这个 id（不是数组时按空表算，与 `Config.reload()` 同一判据） */
function hasId(value: unknown, id: string): boolean {
  return asArray(value).some((row) => textOf(asRecord(row).id) === id);
}
