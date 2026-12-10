/**
 * 这段会话用哪个模型：会话级覆盖 > Agent 定义 > 全局默认。三级解析只有这一处实现。
 *
 * 每一级都核同一件事：那个 id 在配置里真的有一条模型，而且它指向的端点有地址。核不过就停在那一级
 * 并抛错，不往下掉 —— 会话行上那个 id 是选过的，掉了它会静默地换成另一台模型，界面上看不出异常。
 * 建会话与唤醒都走这一处：解析不出就不落行、不造执行体，失败停在发起的那一刻。
 */
import type { Model, ModelDeclaration } from "@ai-zen/agents-core";

import type { App } from "../app/App.js";
import { type ConfigModel } from "../config/Config.js";
import { ChatCompletionsModel } from "./ChatCompletionsModel.js";
import { HostError } from "../shared/hostError.js";

export type ModelDeps = Pick<App, "config" | "definitions" | "assets">;

export interface ModelRequest {
  /** 会话行上的覆盖；null 与不传是同一件事 */
  readonly sessionModelId?: string | null;
  /** 这次要用的定义；null 与不传是同一件事：没有指名任何定义 */
  readonly agentId?: string | null;
}

export interface ResolvedModel {
  /** 配置里那一条的 id，落进会话行的那一格 */
  readonly modelId: string;
  readonly model: Model;
}

export function resolveModel(app: ModelDeps, request: ModelRequest): ResolvedModel {
  const sessionModelId = request.sessionModelId ?? null;
  if (sessionModelId !== null) {
    return at(app, `the session model override "${sessionModelId}"`, sessionModelId);
  }

  const agentId = request.agentId ?? null;
  const definition = agentId === null ? undefined : app.definitions.get(agentId);
  if (agentId !== null && definition === undefined) {
    throw new HostError(
      "invalid-params",
      "agent-missing",
      `Cannot resolve the model of this session: agent "${agentId}" has no definition in the data root`,
      { entity: "agent", agentId },
    );
  }
  if (definition !== undefined && definition.modelId !== null) {
    return at(app, `the model bound to agent "${agentId}"`, definition.modelId);
  }

  const fallback = app.config.defaultModel;
  if (fallback !== null) return at(app, `the configuration's defaultModel`, fallback);

  // 句子把三级各自缺什么一次说清：只说「没有模型」时，人得自己猜该去配置里补一格还是去定义里补一格
  const missed = [
    "the session carries no model id",
    agentId === null ? "no agent was named" : `agent "${agentId}" has no modelId`,
  ];
  throw new HostError(
    "invalid-params",
    "model-missing",
    `Cannot resolve the model of this session: ${missed.join(", ")}, and the configuration has no defaultModel`,
    { entity: "model" },
  );
}

/**
 * 一级落定：把 id 换成一台造好的模型。`source` 是这一级的读法，句子带上它才知道该去改哪里。
 * 这里会出什么错：配置里那一条在这、而端点没地址时照样把模型造出来，失败会推迟到第一次请求，
 * 句子从「这条模型用不了」变成「连接被拒」。
 */
function at(app: ModelDeps, source: string, modelId: string): ResolvedModel {
  const found = app.config.model(modelId);
  if (found === undefined) {
    throw new HostError(
      "invalid-params",
      "model-missing",
      `Cannot use ${source}: the configuration has no model with id "${modelId}", or its endpoint has no baseUrl`,
      { entity: "model", modelId },
    );
  }
  return {
    modelId: found.model.id,
    model: new ChatCompletionsModel({
      id: found.model.modelName,
      declaration: declarationOf(found.model),
      baseUrl: found.endpoint.baseUrl,
      apiKey: found.endpoint.apiKey,
      // `file_id` 是端点维度的资源：查那一张表要的是这一台端点的 id，不是模型的 id
      endpointId: found.endpoint.id,
      /**
       * 图片块出网要的那两口，直接指向素材域的两处内存状态。两个方法都是同步的：
       * 方言在拼请求体那一拍里没有 await，出网路上也不做 IO（唤醒时已经装好了）。
       */
      assets: {
        fileIdOf: (assetId, endpointId) => app.assets.fileIdOf(assetId, endpointId),
        contentOf: (assetId) => {
          const row = app.assets.get(assetId);
          if (row === undefined) return undefined;
          const bytes = app.assets.bytesOf(assetId);
          return bytes === undefined ? undefined : { bytes, mimeType: row.mime };
        },
      },
    }),
  };
}

/**
 * 一名模型的事实。配置里只有一个 `vision` 是「收不收图」的判据；`reasoningLevels` 那一格对应的
 * 声明还没有落（`ModelDeclaration` 今天只有输入模态与工具两项）。
 * `tools` 先一律 true：配置里没有一格说「这条模型不会发工具调用」，要真值得让定义域多读一格。
 * 这里会出什么错：把它写成 false，工具面上那几把在每一段会话里都不出现，而配置里明明能用。
 */
function declarationOf(model: ConfigModel): ModelDeclaration {
  return { input: model.vision ? ["text", "image"] : ["text"], tools: true };
}
