import { z } from "zod";

import {
  endpointRowSchema,
  imageModelRowSchema,
  textModelRowSchema,
} from "../../models/records.js";
import { borrowedSchema } from "../schema.js";
import { hostProcedure, type HostRoutes } from "../t.js";

const endpointsResult = z.object({ endpoints: z.array(endpointRowSchema) });
const endpointResult = z.object({ endpoint: endpointRowSchema });
const textModelsResult = z.object({ textModels: z.array(textModelRowSchema) });
const textModelResult = z.object({ textModel: textModelRowSchema });
const imageModelsResult = z.object({ imageModels: z.array(imageModelRowSchema) });
const imageModelResult = z.object({ imageModel: imageModelRowSchema });
const changedResult = z.object({ changed: z.boolean() });

const endpointInput = z.object({ endpoint: borrowedSchema<Record<string, unknown>>() });
const endpointChangeInput = z.object({
  endpointId: z.string(),
  change: borrowedSchema<Record<string, unknown>>(),
});
const textModelInput = z.object({ textModel: borrowedSchema<Record<string, unknown>>() });
const imageModelInput = z.object({ imageModel: borrowedSchema<Record<string, unknown>>() });
const textModelChangeInput = z.object({
  textModelId: z.string(),
  change: borrowedSchema<Record<string, unknown>>(),
});
const imageModelChangeInput = z.object({
  imageModelId: z.string(),
  change: borrowedSchema<Record<string, unknown>>(),
});

export const modelsRoutes = {
  "models.endpoints.list": hostProcedure
    .input(z.void())
    .output(endpointsResult)
    .query(({ ctx }) => ({ endpoints: ctx.app.models.endpoints() })),
  "models.endpoints.create": hostProcedure
    .input(endpointInput)
    .output(endpointResult)
    .mutation(async ({ input, ctx }) => ({
      endpoint: await ctx.app.models.createEndpoint(input.endpoint),
    })),
  "models.endpoints.update": hostProcedure
    .input(endpointChangeInput)
    .output(endpointResult)
    .mutation(async ({ input, ctx }) => ({
      endpoint: await ctx.app.models.updateEndpoint(input.endpointId, input.change),
    })),
  "models.endpoints.delete": hostProcedure
    .input(z.object({ endpointId: z.string() }))
    .output(changedResult)
    .mutation(async ({ input, ctx }) => ({ changed: (await ctx.app.models.removeEndpoint(input.endpointId)).changed })),
  "models.textModels.list": hostProcedure
    .input(z.void())
    .output(textModelsResult)
    .query(({ ctx }) => ({ textModels: ctx.app.models.textModels() })),
  "models.textModels.create": hostProcedure
    .input(textModelInput)
    .output(textModelResult)
    .mutation(async ({ input, ctx }) => ({
      textModel: await ctx.app.models.createTextModel(input.textModel),
    })),
  "models.textModels.update": hostProcedure
    .input(textModelChangeInput)
    .output(textModelResult)
    .mutation(async ({ input, ctx }) => ({
      textModel: await ctx.app.models.updateTextModel(input.textModelId, input.change),
    })),
  "models.textModels.delete": hostProcedure
    .input(z.object({ textModelId: z.string() }))
    .output(changedResult)
    .mutation(async ({ input, ctx }) => ({ changed: (await ctx.app.models.removeTextModel(input.textModelId)).changed })),
  "models.textModels.reset": hostProcedure
    .input(z.object({ textModelId: z.string() }))
    .output(textModelResult)
    .mutation(async ({ input, ctx }) => ({
      textModel: await ctx.app.models.resetTextModel(input.textModelId),
    })),
  "models.imageModels.list": hostProcedure
    .input(z.void())
    .output(imageModelsResult)
    .query(({ ctx }) => ({ imageModels: ctx.app.models.imageModels() })),
  "models.imageModels.create": hostProcedure
    .input(imageModelInput)
    .output(imageModelResult)
    .mutation(async ({ input, ctx }) => ({
      imageModel: await ctx.app.models.createImageModel(input.imageModel),
    })),
  "models.imageModels.update": hostProcedure
    .input(imageModelChangeInput)
    .output(imageModelResult)
    .mutation(async ({ input, ctx }) => ({
      imageModel: await ctx.app.models.updateImageModel(input.imageModelId, input.change),
    })),
  "models.imageModels.delete": hostProcedure
    .input(z.object({ imageModelId: z.string() }))
    .output(changedResult)
    .mutation(async ({ input, ctx }) => ({ changed: (await ctx.app.models.removeImageModel(input.imageModelId)).changed })),
  "models.imageModels.reset": hostProcedure
    .input(z.object({ imageModelId: z.string() }))
    .output(imageModelResult)
    .mutation(async ({ input, ctx }) => ({
      imageModel: await ctx.app.models.resetImageModel(input.imageModelId),
    })),
} as const satisfies HostRoutes;
